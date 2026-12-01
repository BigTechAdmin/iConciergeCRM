# =============================================================================
# LGERP - REFRESH THE TEST ENVIRONMENT FROM PRODUCTION.
# Double-click Refresh-Test.bat to run this.
#
# =============================================================================
# WHAT THIS DOES, AND WHY IT IS THE OPERATION WITH THE DANGER IN IT
# =============================================================================
# A test environment is only worth having if the data in it is real. So this
# takes a backup of production, restores it into the test database, and then
# makes the copy SAFE before anybody can use it:
#
#   1. Check the SOURCE is production and the TARGET is not. Refuse otherwise.
#   2. Back production up, using backup-windows.ps1 - the same nightly path every
#      council already exercises, not a second pg_dump written for this script.
#   3. Restore that dump into the test database.
#   4. RE-STAMP the test database as test. Until this happens the copy is
#      carrying production's stamp, which is the most dangerous minute in the
#      whole procedure.
#   5. Decide what happens to resident contact details. See below - it is a real
#      decision with a real cost, so this script asks rather than choosing.
#
# =============================================================================
# THE DIRECTION. THERE IS ONLY ONE.
# =============================================================================
# The catastrophic version of this operation is running it backwards: naming
# production as the target and replacing the council's live register with
# yesterday's copy. Every payment, service request, rate adjustment and document
# filed since the backup is gone, there is no undo, and nobody notices until a
# resident rings about a receipt that no longer exists.
#
# So the direction is checked from the DATABASES THEMSELVES, not from which file
# the operator opened. `node db\environment-stamp.js --refuse-production` reads
# the stamp inside the target database and exits non-zero if it is production -
# or if it carries no stamp at all, because "we could not tell" is not "it is
# safe": a copy of production is indistinguishable from production by looking at
# the data in it. There is no switch to override this.
#
# =============================================================================
# WHAT HAPPENS TO RESIDENTS' EMAIL ADDRESSES AND MOBILE NUMBERS
# =============================================================================
# This is a genuine decision with a cost on both sides, so the script PRESENTS it
# rather than choosing silently.
#
#   KEEP (-Contacts Keep)
#     The test environment holds the real contact register. Nothing can reach it:
#     outbound sending is blocked at the socket, in the API, and it fails closed -
#     a channel added next year that nobody guarded is blocked too. Testing is
#     faithful: an email template renders against real names, a notification
#     audience is the real size, and a bad address in production is a bad address
#     in the rehearsal, which is exactly the sort of thing a rehearsal is for.
#     What you are relying on is the block, and the block is the thing this whole
#     feature is built around.
#
#   SCRAMBLE (-Contacts Scramble)
#     Every email address and mobile number in the copy is replaced with an
#     invented one. Not only the resident's: their additional contacts, their
#     PORTAL LOGIN, staff, job applicants, councillors, consultation
#     participants, debtors, creditors, contractors, and the stored record of
#     which address each notice was actually sent to. People's names and postal
#     addresses become invented ones too, and tax file numbers, staff bank
#     details, licence and concession card numbers are removed (the
#     $identitySql block). The full contact list is the $sql
#     block further down, and db/environmenttest.js fails the build if the
#     database has a contact column that block does not cover, so the sentence
#     you are reading cannot quietly stop being true.
#     Now the data cannot hurt anybody even if it leaves the
#     building - a laptop, a vendor's support session, a training room full of
#     new starters, a dump copied to a USB stick. The cost is real: your
#     notification counts stop matching production, "why did this resident not
#     get their notice?" becomes untestable, and any bug that depends on the
#     shape of real data stops reproducing. Scrambling is also ONE-WAY: it
#     happens here, inside the refresh, because doing it later means a window in
#     which the unscrambled copy existed.
#
#   THE RECOMMENDATION, stated so it can be argued with: KEEP when the test
#   environment sits on the same secured network as production, under the same
#   access control, used by the same staff. SCRAMBLE the moment anybody who is
#   not authorised to see the council's contact register can reach it - an
#   implementation partner, an external tester, a training cohort - or when a
#   copy of it will leave the council's network.
#
#   Whichever is chosen is written into platform.environment_stamp, so the
#   question "was that copy scrambled?" has an answer a year later.
#
# Usage:
#   Refresh-Test.bat                          ask about contact details
#   Refresh-Test.bat -Contacts Keep           unattended, keep them
#   Refresh-Test.bat -Contacts Scramble       unattended, scramble them
#   Refresh-Test.bat -Point YearEnd           record which moment the copy is of
#   Refresh-Training.bat                      the same, into the TRAINING install
#
# TWO TARGETS, ONE PROCESS (WP18.02). -Target Training refreshes the third
# environment (Setup-Training.bat, local-config-training.ps1) with exactly the
# same checks, the same backup and the same masking as test. Nothing below is
# written twice: the target only decides which configuration file is read,
# what the copy is stamped, and which launcher the last line names.
#
# -Point is the moment in the council's year the copy is taken at, because
# that is what a refresh is FOR: YearEnd (after the close, to rehearse the
# statements), RateStrike (after the levy, to rehearse notices and
# instalments), Revaluation (after a valuation load, to rehearse the
# categorisation and the rate model) or AsNeeded. It is recorded in the copy and
# shown on its banner, so a training room knows what it is looking at.
# =============================================================================
param(
  # No default on purpose. An unattended run must state which it wants; see the
  # block above. A silent default here would be the script making the council's
  # privacy decision for them and not telling them it had.
  [ValidateSet('Keep','Scramble')]
  [string]$Contacts = '',
  # Which non-production install to refill. Never production: there is no
  # value here that names it, and the stamp check below refuses it anyway.
  [ValidateSet('Test','Training')]
  [string]$Target = 'Test',
  # The moment in the council's year this copy is of. See the usage above.
  [ValidateSet('YearEnd','RateStrike','Revaluation','AsNeeded')]
  [string]$Point = 'AsNeeded',
  # Skip taking a fresh backup and use this dump instead. For a second attempt
  # after a restore failed, so a large council does not pay for the dump twice.
  [string]$FromBackup = ''
)
$ErrorActionPreference = 'Stop'
# See the note in backup-windows.ps1: under PowerShell 7.4+ a non-zero exit from
# a native command becomes a terminating error, which would make every
# `if ($LASTEXITCODE -ne 0)` below unreachable and replace a sentence written for
# the operator with a stack trace.
if ($PSVersionTable.PSVersion.Major -ge 7) { $PSNativeCommandUseErrorActionPreference = $false }
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location -LiteralPath $root

$isTraining   = ($Target -eq 'Training')
$targetEnv    = if ($isTraining) { 'training' } else { 'test' }
$targetLabel  = if ($isTraining) { 'TRAINING' } else { 'TEST' }
$targetConfig = if ($isTraining) { 'local-config-training.ps1' } else { 'local-config-test.ps1' }
$targetSetup  = if ($isTraining) { 'Setup-Training.bat' } else { 'Setup-Test.bat' }
$targetStart  = if ($isTraining) { 'Start-Training.bat (API 3200, website 5373)' } else { 'Start-Test.bat (API 3100, website 5273)' }
$pointCode    = @{ 'YearEnd' = 'year_end'; 'RateStrike' = 'rate_strike'; 'Revaluation' = 'revaluation'; 'AsNeeded' = 'as_needed' }[$Point]

Write-Host "===================================================" -ForegroundColor Magenta
Write-Host " LGERP - Refresh the $targetLabel environment from PRODUCTION" -ForegroundColor Magenta
Write-Host "===================================================" -ForegroundColor Magenta

# ---- 0. Both environments must exist ----------------------------------------
if (-not (Test-Path -LiteralPath "$root\local-config.ps1")) {
  Write-Host "`n  local-config.ps1 not found - there is no production install here. Run Setup.bat first.`n" -ForegroundColor Red
  exit 1
}
if (-not (Test-Path -LiteralPath "$root\$targetConfig")) {
  Write-Host "`n  $targetConfig not found - there is no $targetEnv environment here yet." -ForegroundColor Red
  Write-Host "  Run $targetSetup first, then run this to fill it with a copy of the real data.`n" -ForegroundColor Red
  exit 1
}

function Find-PgTool($name) {
  $cmd = Get-Command $name -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  $candidates = Get-ChildItem -LiteralPath 'C:\Program Files\PostgreSQL' -Directory -ErrorAction SilentlyContinue |
                Sort-Object Name -Descending |
                ForEach-Object { Join-Path $_.FullName "bin\$name.exe" }
  foreach ($c in $candidates) { if (Test-Path -LiteralPath $c) { return $c } }
  return $null
}
$pgRestore = Find-PgTool 'pg_restore'
$psql      = Find-PgTool 'psql'
if (-not $pgRestore -or -not $psql) {
  Write-Host "`n  Could not find pg_restore / psql. They come with PostgreSQL," -ForegroundColor Red
  Write-Host "  usually in a folder like C:\Program Files\PostgreSQL\16\bin.`n"
  exit 1
}

# ---- 1. Read both connection strings, in isolation ---------------------------
#
# Each config file is dot-sourced into a SEPARATE variable and the environment
# variable is put back afterwards. Dot-sourcing both into $env:DATABASE_URL and
# relying on the order would mean the whole safety of this script rested on two
# lines not being swapped by a later edit.
$saved = $env:DATABASE_URL
. "$root\local-config.ps1";      $prodUrl = $env:DATABASE_URL
. "$root\$targetConfig"; $testUrl = $env:DATABASE_URL
$env:DATABASE_URL = $saved

if (-not $prodUrl -or -not $testUrl) {
  Write-Host "`n  One of the two configuration files does not set DATABASE_URL.`n" -ForegroundColor Red
  exit 1
}
if ($prodUrl -eq $testUrl) {
  Write-Host "`n  ================================================================" -ForegroundColor Red
  Write-Host "   REFUSED - BOTH ENVIRONMENTS POINT AT THE SAME DATABASE."         -ForegroundColor Red
  Write-Host "  ================================================================" -ForegroundColor Red
  Write-Host "   Two environments sharing a database are one environment, and the" -ForegroundColor Red
  Write-Host "   one they share is the council's live register. This refresh would" -ForegroundColor Red
  Write-Host "   restore production over itself."                                  -ForegroundColor Red
  Write-Host "   Fix DATABASE_URL in $targetConfig and run this again.`n"          -ForegroundColor Red
  exit 1
}

$prodDbName = ([System.Uri]$prodUrl).AbsolutePath.TrimStart('/')
$testDbName = ([System.Uri]$testUrl).AbsolutePath.TrimStart('/')
Write-Host "`n  From (production): $prodDbName"
Write-Host "  Into ($targetEnv)  : $testDbName"
Write-Host "  Taken at         : $Point"

# ---- 2. THE DIRECTION CHECK. Nothing happens before this passes -------------
Write-Host "`n[1/6] Checking which database is which..."

$env:DATABASE_URL = $prodUrl
& node "$root\db\environment-stamp.js" --require production
if ($LASTEXITCODE -ne 0) {
  $env:DATABASE_URL = $saved
  Write-Host "`n  The database local-config.ps1 points at is not stamped as production." -ForegroundColor Red
  Write-Host "  A refresh copies FROM production, so this one has nothing to copy from."  -ForegroundColor Red
  Write-Host "  Nothing has been changed.`n"                                              -ForegroundColor Red
  exit 1
}

$env:DATABASE_URL = $testUrl
& node "$root\db\environment-stamp.js" --refuse-production
if ($LASTEXITCODE -ne 0) {
  $env:DATABASE_URL = $saved
  Write-Host "`n  Nothing has been changed.`n" -ForegroundColor Red
  exit 1
}
$env:DATABASE_URL = $saved
Write-Host "  Both databases are what they say they are." -ForegroundColor Green

# ---- 3. The contact-details decision ----------------------------------------
if (-not $Contacts) {
  Write-Host "`n  ------------------------------------------------------------" -ForegroundColor Cyan
  Write-Host "   WHAT SHOULD HAPPEN TO RESIDENTS' EMAIL ADDRESSES AND MOBILE"   -ForegroundColor Cyan
  Write-Host "   NUMBERS IN THE COPY?"                                          -ForegroundColor Cyan
  Write-Host "  ------------------------------------------------------------" -ForegroundColor Cyan
  Write-Host "   K = KEEP them."
  Write-Host "       Testing stays faithful - real names on templates, real"
  Write-Host "       audience sizes, real bad addresses. Nothing can reach them:"
  Write-Host "       the test environment does not send email, text messages,"
  Write-Host "       push alerts or card payments, and that block is at the"
  Write-Host "       network, not a setting somebody can switch off."
  Write-Host ""
  Write-Host "   S = SCRAMBLE them."
  Write-Host "       Every address and mobile number is replaced with an invented"
  Write-Host "       one - residents, their contacts, their portal logins, staff,"
  Write-Host "       job applicants, councillors, and the record of which address"
  Write-Host "       each notice was sent to. The copy then holds no way of"
  Write-Host "       reaching anybody, so it cannot hurt them even if it leaves"
  Write-Host "       the building. The cost is real: notification counts stop matching"
  Write-Host "       production and 'why did this resident not get their notice?'"
  Write-Host "       becomes untestable. It cannot be undone."
  Write-Host ""
  Write-Host "   Keep them if this test environment is on the council's own"      -ForegroundColor Yellow
  Write-Host "   network, used by the same staff, under the same access control." -ForegroundColor Yellow
  Write-Host "   Scramble them the moment anybody who is not entitled to see the" -ForegroundColor Yellow
  Write-Host "   council's contact register can reach it - a partner, an external" -ForegroundColor Yellow
  Write-Host "   tester, a training room - or if a copy will leave the network."   -ForegroundColor Yellow
  Write-Host ""
  $answer = Read-Host "  K to keep, S to scramble (or Enter to cancel)"
  switch ($answer.ToUpper()) {
    'K' { $Contacts = 'Keep' }
    'S' { $Contacts = 'Scramble' }
    default { Write-Host "`n  Cancelled. Nothing has been changed.`n"; exit 0 }
  }
}
Write-Host "  Contact details in the copy: $($Contacts.ToUpper())" -ForegroundColor Cyan

# ---- 4. Back production up ---------------------------------------------------
# Deliberately backup-windows.ps1 rather than a pg_dump of this script's own.
# That path runs at every council every night; it knows about the two tables that
# must be dumped without their data, it checks whether the attachment files are
# covered, and it fails loudly rather than writing half a backup. A second dump
# path written for this script would be a backup path nobody tests, discovered on
# the day it matters.
if ($FromBackup) {
  if (-not (Test-Path -LiteralPath $FromBackup)) { Write-Host "`n  No such file: $FromBackup`n" -ForegroundColor Red; exit 1 }
  $dump = (Get-Item -LiteralPath $FromBackup).FullName
  Write-Host "`n[2/6] Using the backup you named: $dump" -ForegroundColor Yellow
  Write-Host "  The test environment will be as old as that file." -ForegroundColor Yellow
} else {
  Write-Host "`n[2/6] Backing up production..."
  $before = @(Get-ChildItem -LiteralPath (Join-Path $root 'backups') -Filter 'lgerp_*.dump' -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName })
  & "$root\backup-windows.ps1" -ConfigFile 'local-config.ps1' -AcceptIncomplete
  # Exit code 2 means "the database is backed up but the attachment FILES are
  # not". For a nightly backup that is a failure worth shouting about. For a
  # refresh it is not fatal: the test environment shares nothing with the
  # production attachment store and must never write to it, so a test copy with
  # rows pointing at files it cannot see is a known, harmless limitation rather
  # than a lost backup. Said out loud below so nobody is surprised by a missing
  # photograph in test.
  if ($LASTEXITCODE -notin @(0, 2)) {
    Write-Host "`n  The production backup failed. The test environment has NOT been touched.`n" -ForegroundColor Red
    exit 1
  }
  $after = @(Get-ChildItem -LiteralPath (Join-Path $root 'backups') -Filter 'lgerp_*.dump' -ErrorAction SilentlyContinue |
             Where-Object { $_.Name -match '^lgerp_\d{4}-\d{2}-\d{2}_\d{6}\.dump$' } |
             Sort-Object LastWriteTime -Descending)
  if (-not $after -or $after.Count -eq 0) {
    Write-Host "`n  The backup reported success but no dump file appeared. Stopping.`n" -ForegroundColor Red
    exit 1
  }
  $dump = $after[0].FullName
  if ($before -contains $dump) {
    Write-Host "`n  No NEW backup file was written. Stopping rather than restoring an old one.`n" -ForegroundColor Red
    exit 1
  }
}

# ---- 5. Open the refresh record ---------------------------------------------
# Written BEFORE the restore, not after, so a refresh that dies half way leaves a
# row saying it started and never finished - which is exactly what somebody
# looking at a strange test environment needs to see. The partial unique index in
# migration 0237 allows only one unfinished row, so a second refresh started
# while this one is running is refused by the database rather than by luck.
$env:DATABASE_URL = $testUrl
$refreshNote = "from $prodDbName via $([System.IO.Path]::GetFileName($dump)), contacts $($Contacts.ToLower())"
& $psql --dbname="$testUrl" -v ON_ERROR_STOP=1 -c @"
INSERT INTO platform.environment_refresh (source_label, backup_file, contact_handling, refresh_point)
VALUES ('$prodDbName', '$([System.IO.Path]::GetFileName($dump))', '$($Contacts.ToLower())', '$pointCode')
"@ | Out-Null
if ($LASTEXITCODE -ne 0) {
  Write-Host "`n  Could not open a refresh record in the test database." -ForegroundColor Red
  Write-Host "  The database allows only one UNFINISHED refresh row at a time, so there are" -ForegroundColor Red
  Write-Host "  two reasons this happens and they need different answers:" -ForegroundColor Red
  Write-Host ""
  Write-Host "    1. Another refresh really is running. Wait for it, then try again." -ForegroundColor Red
  Write-Host ""
  Write-Host "    2. A PREVIOUS refresh died before it could close its record - the window" -ForegroundColor Red
  Write-Host "       was closed, the PC restarted, the network dropped. Nothing is running" -ForegroundColor Red
  Write-Host "       and nothing will ever close that row on its own. Check, then close it:" -ForegroundColor Red
  Write-Host ""
  Write-Host "         SELECT * FROM platform.environment_refresh WHERE finished_at IS NULL;" -ForegroundColor Yellow
  Write-Host "         UPDATE platform.environment_refresh" -ForegroundColor Yellow
  Write-Host "            SET finished_at = now(), outcome = 'abandoned'" -ForegroundColor Yellow
  Write-Host "          WHERE finished_at IS NULL;" -ForegroundColor Yellow
  Write-Host ""
  Write-Host "       Run those against the TEST database - the DATABASE_URL set in" -ForegroundColor Red
  Write-Host "       $targetConfig, not the production one." -ForegroundColor Red
  Write-Host ""
  Write-Host "  Nothing has been changed.`n" -ForegroundColor Red
  $env:DATABASE_URL = $saved
  exit 1
}

# ---- 6. Restore into test ----------------------------------------------------
Write-Host "`n[3/6] Restoring into $testDbName. This can take several minutes..."
Write-Host "  Close the TEST server window first if it is open, or the restore will fail." -ForegroundColor Yellow
& $pgRestore --dbname="$testUrl" --clean --if-exists --no-owner --no-privileges "$dump"
$restoreCode = $LASTEXITCODE

# pg_restore exits non-zero for warnings as well as failures (dropping an object
# that was never there, most often), so check what actually landed rather than
# guessing from the code.
$check = & $psql --dbname="$testUrl" -t -A -c "SELECT count(*) FROM information_schema.tables WHERE table_schema IN ('property','platform','meta')" 2>$null
$tables = 0; [int]::TryParse(("$check").Trim(), [ref]$tables) | Out-Null
if ($tables -lt 50) {
  & $psql --dbname="$testUrl" -c "UPDATE platform.environment_refresh SET finished_at=now(), outcome='failed', detail='restore produced only $tables tables' WHERE finished_at IS NULL" 2>$null | Out-Null
  Write-Host "`n  The restore did NOT work - only $tables tables are present." -ForegroundColor Red
  Write-Host "  The test database is not usable in this state. Production is untouched.`n" -ForegroundColor Red
  $env:DATABASE_URL = $saved
  exit 1
}
Write-Host "  Restored - $tables tables." -ForegroundColor Green
if ($restoreCode -ne 0) {
  Write-Host "  (pg_restore reported warnings. Warnings about dropping objects that did not exist are normal.)" -ForegroundColor Yellow
}

# ---- 7. THE MOST DANGEROUS MINUTE IS THE ONE THAT JUST ENDED ----------------
#
# The test database now contains production, INCLUDING PRODUCTION'S ENVIRONMENT
# STAMP. Until the line below runs, anyone starting the test server is running a
# database that claims to be production. The API still refuses to send, because
# the server's own LGERP_ENVIRONMENT says test and both have to agree - that
# belt-and-braces exists precisely for this window - but the state is wrong and
# it is fixed immediately rather than left to the next person.
Write-Host "`n[4/6] Marking the copy as the $targetEnv environment..."
& node "$root\db\environment-stamp.js" $targetEnv --by "refresh-$targetEnv" --note "$refreshNote, taken at $Point"
if ($LASTEXITCODE -ne 0) {
  Write-Host "`n  ================================================================" -ForegroundColor Red
  Write-Host "   THE COPY COULD NOT BE MARKED AS $targetLabel."                    -ForegroundColor Red
  Write-Host "  ================================================================" -ForegroundColor Red
  Write-Host "   The restore worked, but that database is still carrying"          -ForegroundColor Red
  Write-Host "   production's own stamp. DO NOT USE IT until this is fixed:"       -ForegroundColor Red
  Write-Host "     set DATABASE_URL to the test database and run"                  -ForegroundColor Red
  Write-Host "     node db\environment-stamp.js $targetEnv --by operator"          -ForegroundColor Red
  Write-Host "  ================================================================`n" -ForegroundColor Red
  $env:DATABASE_URL = $saved
  exit 1
}

# ---- 8. Contact details ------------------------------------------------------
Write-Host "`n[5/6] Contact details..."
if ($Contacts -eq 'Scramble') {
  # ONE STATEMENT PER TABLE, INSIDE ONE TRANSACTION. A scramble that half ran is
  # worse than one that did not run at all: it looks done.
  #
  # The replacement is derived from the row's own id, so it is stable across
  # refreshes (the same test resident keeps the same invented address, which is
  # what makes a saved test script keep working) and cannot collide.
  # `example.com` and `example.net` are reserved by RFC 2606 and can never be
  # delivered to; the mobile numbers are in the 0491 570 xxx block Australian
  # media are told to use in drama, which is not assigned to anybody.
  #
  # The modulo sits INSIDE abs() on purpose. hashtext can return the most
  # negative 32-bit integer, and abs() of that overflows, which would abort the
  # whole transaction and leave the real contact register in the copy.
  #
  # THIS LIST IS NOT MAINTAINED BY HAND AND MUST NOT BE.
  # For a long time it covered property.customer, property.customer_contact and
  # the two device tables, and nothing else - so a scrambled copy still held
  # every resident's portal login, every staff and job applicant address, every
  # consultation submitter, and a per-message log of exactly where each notice
  # went. The script said three times that it did not. It does now, and what
  # keeps it true is not care: db/environmenttest.js reads THIS FILE, lists every
  # contact-shaped column in the whole database from information_schema, and
  # FAILS THE BUILD if one of them is neither updated below nor declared exempt
  # in the block immediately above. Add a contact column to a migration without
  # adding it here and the release gate stops, which is the only place that
  # mistake can still be caught cheaply.
  #
  # SCRAMBLE-EXEMPT declarations. A few columns match the contact shape and are
  # deliberately left alone. Each one needs a reason good enough to write down.
  #
  # SCRAMBLE-EXEMPT: property.complaint_external_body.email
  #   The public enquiry address of an oversight body such as the Ombudsman,
  #   published on its own website. It names an organisation, not a person.
  # SCRAMBLE-EXEMPT: platform.outbound_withheld.recipient
  #   Already redacted where it is written (outbound-guard.ts calls
  #   redactTarget before the row is inserted), and only a NON-production
  #   environment ever writes a row into this table, so a dump of production
  #   cannot carry one.
  # SCRAMBLE-EXEMPT: platform.push_credential.fcm_client_email
  #   The council's own Google service account for push, not a person's address.
  #   The table has no id column to derive a replacement from either. Note this
  #   is a CREDENTIAL and a scrambled copy still holds the rest of it, which is
  #   a separate question from contact details and is not settled here.
  # SCRAMBLE-EXEMPT: platform.email_letterhead.footer_email
  # SCRAMBLE-EXEMPT: platform.email_letterhead.footer_phone
  #   The COUNCIL'S OWN published contact details - the switchboard number and
  #   the customer service mailbox it prints on its letterhead and puts on a
  #   sign outside its office. They name an organisation, not a person, so
  #   there is nobody to protect by scrambling them, and one row exists ever.
  #   Left real on purpose: a refreshed test environment is where a council
  #   checks what its emails look like, and a letterhead carrying a scrambled
  #   phone number would be checking the wrong thing. Nothing leaves a test
  #   environment anyway - outboundGateFor withholds every message before a
  #   letterhead is ever read.
  # SCRAMBLE-EXEMPT: property.due_watch.notify_email
  #   The COUNCIL'S OWN INTERNAL MAILBOX, on exactly the footer_email reasoning
  #   above: the address a daily list of expiring contracts or overdue WHS
  #   actions goes to, typed by an administrator in Administration ->
  #   Reminders. It names a team, not a person - procurement@, works@, safety@ -
  #   and there are at most as many rows as there are things the council
  #   watches, which is nine.
  #   Left real on purpose, and this is the one where scrambling would do actual
  #   harm: a refreshed test environment is where a council checks that its
  #   reminders are set up the way it meant them, and a scrambled address would
  #   be checking nothing. Nothing is sent from a test environment in any case -
  #   outboundGateFor withholds every message, and property.due_reminder records
  #   it as withheld rather than as sent.
  #   NOT A RESIDENT'S ADDRESS, and that is structural rather than a convention:
  #   every resident-facing reminder goes through NotificationsService, which
  #   reads the resident's address off property.customer, which IS scrambled
  #   below. This column cannot hold a resident's address.
  # SCRAMBLE-EXEMPT: property.water_settings.swim_contact_email
  #   The COUNCIL'S OWN RETURN CONTACT, on the footer_email reasoning above: the
  #   officer and mailbox the NSW Water Supply and Sewerage Performance
  #   Monitoring return (SWIM) is lodged under, typed by an administrator in
  #   Water Billing -> Settings. It names the council's water business, not a
  #   resident, and water_settings is a SINGLETON - one row, id = 1, enforced by
  #   a check constraint - so there is no volume of personal information here to
  #   protect.
  #   Left real on purpose: a refreshed test environment is where a council
  #   checks that its annual return comes out right, and a return lodged under a
  #   scrambled contact would be checking nothing. Nothing leaves a test
  #   environment in any case.
  #   NOT A RESIDENT'S ADDRESS, structurally: every water notice to a household
  #   goes through NotificationsService, which reads the address off
  #   property.customer, which IS scrambled below.
  # SCRAMBLE-EXEMPT: property.plant_settings.commissioning_notify_email
  #   The COUNCIL'S OWN INTERNAL MAILBOX, on the due_watch.notify_email
  #   reasoning above: the procurement or stores address that is told a newly
  #   commissioned machine still needs a fuel card, a toll tag, insurance and
  #   roadside assistance, typed by an administrator in Plant and Fleet ->
  #   Settings. It names a team - procurement@, stores@, fleet@ - and
  #   plant_settings is a SINGLETON, one row with id = 1 enforced by a check
  #   constraint, so there is no volume of personal information here to protect.
  #   Left real on purpose: a refreshed test environment is where a council
  #   checks that commissioning a machine actually tells the right people, and a
  #   scrambled address would be checking nothing. Nothing leaves a test
  #   environment in any case - outboundGateFor withholds every message.
  #   NOT A RESIDENT'S ADDRESS, and this one is structural in the strongest
  #   sense available: no part of the plant module has a resident in it at all.
  #   A council's own grader, its service regimes, its fuel and its charge-outs
  #   involve no customer record at any point, so there is no path by which a
  #   household's address could reach this column.
  # SCRAMBLE-EXEMPT: property.contract_settings.records_notify_email
  #   The COUNCIL'S OWN INTERNAL MAILBOX again: the records team told that a
  #   contract has closed and its file can be archived, typed by an
  #   administrator in Contracts -> Settings. It names a team - records@,
  #   information@ - and contract_settings is a SINGLETON, one row with id = 1
  #   enforced by a check constraint, so there is no volume of personal
  #   information here to protect.
  #   Left real on purpose: a refreshed test environment is where a council
  #   checks that closing a contract actually reaches the records team, and a
  #   scrambled address would be checking nothing.
  # SCRAMBLE-EXEMPT: property.register_settings.records_notify_email
  #   THE COUNCIL'S OWN INTERNAL MAILBOX, on exactly the terms as the contract
  #   one above: the records team told which legal documents are ready for the
  #   business classification scheme, typed by an administrator in Registers ->
  #   Settings. It names a team - records@, information@ - and
  #   register_settings is a SINGLETON, one row with id = 1 enforced by a check
  #   constraint, so there is no volume of personal information here to protect.
  #   Left real on purpose: a refreshed test environment is where a council
  #   checks that marking a deed ready for archiving actually reaches the
  #   records team, and a scrambled address would be checking nothing.
  #   NOT A RESIDENT'S ADDRESS, structurally: there is no customer_id on the row
  #   and nothing writes a resident's address to it. The lessee's and the right
  #   holder's own contact details are on their own records and ARE scrambled
  #   below, with the funeral director's and the interment applicant's.
  # SCRAMBLE-EXEMPT: property.procurement_contract.owner_email
  #   THE COUNCIL OFFICER WHO OWNS THE CONTRACT, which is the address the module
  #   writes to before an expiry, a milestone or a notice date. A staff work
  #   address, entered by a contracts officer, on a row that is an agreement
  #   with a business.
  #   Left real on purpose, and this one matters more than most: the single most
  #   useful thing contract management does is tell an officer that a contract
  #   requiring sixty days written notice is fifty-eight days from renewing
  #   itself. A refreshed test environment is where a council checks that
  #   notification actually arrives, and it cannot check that against a
  #   scrambled address.
  #   NOT A RESIDENT'S ADDRESS, structurally: the column holds the COUNCIL'S
  #   side of the agreement, never the contractor's, and there is no path from
  #   property.customer to it. A contractor's own contact detail is on
  #   property.ap_creditor, which is scrambled below with every other supplier.
  # SCRAMBLE-EXEMPT: property.animal_settings.pound_phone
  #   THE POUND'S OWN PUBLISHED TELEPHONE NUMBER, on exactly the external
  #   authority reasoning below. In most NSW councils it is an animal welfare
  #   organisation's switchboard rather than anybody's mobile, it is typed by an
  #   administrator under Companion Animals -> Animal Settings, and
  #   animal_settings is a SINGLETON, one row with id = 1 enforced by a check
  #   constraint, so there is no volume of personal information here to protect.
  #   Nothing in this product dials a number, so no exercise in test can reach
  #   it however hard anybody works the system.
  #   Left real on purpose, and this is the one on this list where scrambling
  #   would do active harm rather than merely prove nothing: it is the number
  #   printed on the notice an owner is handed and the number somebody rings to
  #   find out whether their dog is still alive. A refreshed test environment is
  #   where a council checks that the notice comes out with the right number on
  #   it, and a scrambled one would be checking nothing.
  #   NOT A RESIDENT'S NUMBER, structurally: there is no customer_id on the row
  #   and nothing writes a resident's contact details to it. An animal owner's
  #   own number is on property.customer, which IS scrambled below.
  # SCRAMBLE-EXEMPT: property.external_authority.phone
  # SCRAMBLE-EXEMPT: property.external_authority.after_hours_phone
  #   AN ORGANISATION'S PUBLISHED FAULT LINES, not any person's contact details.
  #   This is the register of the other bodies that own things inside the
  #   council's area - Sydney Water, Ausgrid, Transport for NSW, NBN Co - and
  #   these two columns hold the numbers printed on their bills and on the side
  #   of their vans, typed in by an administrator under Service Requests -> Other
  #   Authorities. There are a dozen or two rows and not one of them is a human
  #   being, which is also why the privacy census classifies the whole table as
  #   third_party, the same as the development-application referral bodies it is
  #   shaped exactly like.
  #
  #   THE PRINCIPLE THIS FOLLOWS, SAID ONCE because it is what decides every
  #   case here: a column is scrambled when an EXERCISE IN TEST COULD SEND TO IT.
  #   That is the whole risk a refresh is protecting against - four thousand
  #   overdue-rates reminders to four thousand real mailboxes, with no unsending
  #   them. Nothing in this product dials a phone number, so a published fault
  #   line cannot be reached by accident however hard anybody exercises the
  #   system, and the ADDRESS COLUMNS BESIDE IT ARE SCRAMBLED BELOW because the
  #   referral send does email those.
  #
  #   Left real on purpose, and after_hours_phone is the one that matters: a
  #   refreshed test environment is where a council rehearses what a resident is
  #   shown when they report a burst main at two in the morning, and a scrambled
  #   number would be rehearsing nothing. The whole point of the register is
  #   handing somebody a route to another organisation, so a route that is
  #   deliberately wrong is the one thing it must not contain.
  #   NOT A RESIDENT'S DETAIL, structurally: there is no customer_id on the table
  #   and no path from property.customer to it. Where a referral touches a
  #   resident's record it is on property.service_request, whose own personal
  #   columns are scrambled below.
  #   THE ONE CASE WORTH NAMING: a council that types a named contact at a
  #   retailer into `notes` has put a person into a third-party register, exactly
  #   as a sole trader's name sits on property.ap_creditor. The screen says so
  #   rather than pretending the column cannot hold one, and `notes` is never
  #   shown to a resident.
  $sql = @"
BEGIN;
-- ---------------------------------------------------------------------------
-- THE RESIDENT REGISTER AND THE PEOPLE AROUND IT
-- ---------------------------------------------------------------------------
UPDATE property.customer
   SET email  = CASE WHEN email IS NULL OR email = '' THEN email
                    ELSE 'resident+' || left(md5(id::text), 10) || '@example.com' END,
       mobile = CASE WHEN mobile IS NULL OR mobile = '' THEN mobile
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END,
       phone  = CASE WHEN phone IS NULL OR phone = '' THEN phone
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
-- The additional-contact register: the resident's partner, their agent, the
-- person to ring about the property. Every bit as real as the customer's own
-- details and just as easy to forget.
UPDATE property.customer_contact
   SET email = CASE WHEN email IS NULL OR email = '' THEN email
                    ELSE 'contact+' || left(md5(id::text), 10) || '@example.net' END,
       phone = CASE WHEN phone IS NULL OR phone = '' THEN phone
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
-- THE RESIDENT'S LOGIN IDENTITY, and the one this block used to miss. A portal
-- account IS an email address: leaving it behind meant a scrambled copy still
-- held every registered resident's sign-in name, which is the single most
-- identifying thing in the whole database.
--
-- Seeded from customer_id rather than the row's own id, and NOT truncated. The
-- prefix is the same hash property.customer got, so the two can still be read
-- as the same invented person; the hash is left whole because this column is
-- UNIQUE, and a ten-character hash that collided on a large council would abort
-- the entire scramble and leave the real register in the copy.
UPDATE property.portal_account
   SET email = CASE WHEN email IS NULL OR email = '' THEN email
                    ELSE 'resident+' || md5(customer_id::text) || '@example.com' END;
-- AND THE TWO TABLES THAT CARRY THE SAME ADDRESS ALONGSIDE IT.
--
-- A confirmation in flight holds the address being proven, which on a change of
-- sign-in address is one the council does not even hold on the account yet, so
-- scrambling the account above would leave the REAL new address sitting in this
-- table. The rows are deleted rather than scrambled: a half-finished
-- confirmation is not something anybody wants to find working in a test copy,
-- and a code that is still live in a refreshed environment is a live code.
DELETE FROM property.portal_email_verification;
-- Emailed password links carry the address they went to and a token that
-- sets a password, so they go for the same reason the confirmations do.
DELETE FROM property.portal_password_link;
-- The resident's own security history keeps the address alongside the account
-- reference, so the record survives the account being erased. That is right in
-- production and it is a second copy of every sign-in address in a test copy.
-- Seeded from account_id so it still reads as the same invented person as the
-- account above, and rows whose account has gone are simply emptied, because
-- there is nothing left to derive a consistent name from.
UPDATE property.portal_account_event
   SET email = CASE WHEN email IS NULL OR email = '' THEN email
                    WHEN account_id IS NULL THEN NULL
                    ELSE 'resident+' || md5(account_id::text) || '@example.net' END;
-- ---------------------------------------------------------------------------
-- STAFF, JOB APPLICANTS AND COUNCILLORS
--
-- These are not residents, which is exactly why they were forgotten. They are
-- still people whose work addresses and mobile numbers the council holds, and a
-- copy handed to an implementation partner hands over the staff directory with
-- it. A job applicant has not even agreed to be a customer of the council.
-- ---------------------------------------------------------------------------
-- Left whole rather than truncated: platform.app_user.email is UNIQUE. Staff
-- sign in with their username, so a scrambled copy still signs in.
UPDATE platform.app_user
   SET email = CASE WHEN email IS NULL OR email = '' THEN email
                    ELSE 'user+' || md5(id::text) || '@example.net' END;
UPDATE property.employee
   SET email = CASE WHEN email IS NULL OR email = '' THEN email
                    ELSE 'staff+' || left(md5(id::text), 10) || '@example.net' END,
       phone = CASE WHEN phone IS NULL OR phone = '' THEN phone
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
UPDATE property.applicant
   SET email = CASE WHEN email IS NULL OR email = '' THEN email
                    ELSE 'applicant+' || left(md5(id::text), 10) || '@example.net' END,
       phone = CASE WHEN phone IS NULL OR phone = '' THEN phone
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
UPDATE property.councillor
   SET email = CASE WHEN email IS NULL OR email = '' THEN email
                    ELSE 'councillor+' || left(md5(id::text), 10) || '@example.net' END,
       phone = CASE WHEN phone IS NULL OR phone = '' THEN phone
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
-- ---------------------------------------------------------------------------
-- COMMUNITY ENGAGEMENT, CONSULTATION AND CAMPAIGNS
--
-- engagement_participant.email is marked confidential in the schema for a
-- reason: a submission to a consultation is a political opinion with a name
-- attached to it.
-- ---------------------------------------------------------------------------
-- Left whole rather than truncated: this column is UNIQUE as well.
UPDATE property.engagement_participant
   SET email = CASE WHEN email IS NULL OR email = '' THEN email
                    ELSE 'participant+' || md5(id::text) || '@example.net' END;
UPDATE property.engagement_project
   SET project_manager_email = CASE WHEN project_manager_email IS NULL OR project_manager_email = '' THEN project_manager_email
                    ELSE 'pm+' || left(md5(id::text), 10) || '@example.net' END;
UPDATE property.community_contact
   SET email  = CASE WHEN email IS NULL OR email = '' THEN email
                    ELSE 'community+' || left(md5(id::text), 10) || '@example.net' END,
       mobile = CASE WHEN mobile IS NULL OR mobile = '' THEN mobile
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END,
       phone  = CASE WHEN phone IS NULL OR phone = '' THEN phone
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
UPDATE property.community_organisation
   SET email = CASE WHEN email IS NULL OR email = '' THEN email
                    ELSE 'org+' || left(md5(id::text), 10) || '@example.net' END,
       phone = CASE WHEN phone IS NULL OR phone = '' THEN phone
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
-- A SNAPSHOT OF THE ADDRESS AT SEND TIME, one row per message. Scrambling the
-- contact register and leaving these behind would keep a per-message log of
-- exactly where every notice went, which is the same disclosure with a date on
-- it. to_address holds either an email address or a mobile number, so the
-- replacement follows the shape of what is there.
UPDATE property.community_campaign_recipient
   SET to_address = CASE WHEN to_address IS NULL OR to_address = '' THEN to_address
                    WHEN to_address LIKE '%@%' THEN 'sent+' || left(md5(id::text), 10) || '@example.net'
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
-- The same snapshot, for event invitations.
UPDATE property.community_event_invitation
   SET to_address = CASE WHEN to_address IS NULL OR to_address = '' THEN to_address
                    WHEN to_address LIKE '%@%' THEN 'invite+' || left(md5(id::text), 10) || '@example.net'
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
UPDATE property.community_event_attendee
   SET person_email = CASE WHEN person_email IS NULL OR person_email = '' THEN person_email
                    ELSE 'attendee+' || left(md5(id::text), 10) || '@example.net' END,
       person_phone = CASE WHEN person_phone IS NULL OR person_phone = '' THEN person_phone
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
-- ---------------------------------------------------------------------------
-- WHAT WAS SENT, AND WHERE IT WENT
-- ---------------------------------------------------------------------------
-- One row per resident per channel per notice, each carrying the address it was
-- actually sent to. On a council that has been running a year this is the
-- largest copy of the contact register in the database.
UPDATE property.notification_delivery
   SET sent_to = CASE WHEN sent_to IS NULL OR sent_to = '' THEN sent_to
                    WHEN sent_to LIKE '%@%' THEN 'delivered+' || left(md5(id::text), 10) || '@example.net'
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
UPDATE property.range_notification
   SET recipient = CASE WHEN recipient IS NULL OR recipient = '' THEN recipient
                    WHEN recipient LIKE '%@%' THEN 'range+' || left(md5(id::text), 10) || '@example.net'
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
-- ---------------------------------------------------------------------------
-- MONEY: DEBTORS, CREDITORS, HARDSHIP AND PAYROLL
--
-- A hardship application is a resident telling the council they cannot pay.
-- ---------------------------------------------------------------------------
UPDATE property.ar_debtor
   SET email = CASE WHEN email IS NULL OR email = '' THEN email
                    ELSE 'debtor+' || left(md5(id::text), 10) || '@example.net' END,
       phone = CASE WHEN phone IS NULL OR phone = '' THEN phone
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
-- Build 58: who paid at the counter, and where the receipt was emailed.
UPDATE property.counter_receipt
   SET payer_email = CASE WHEN payer_email IS NULL OR payer_email = '' THEN payer_email
                          ELSE 'payer+' || left(md5(id::text), 10) || '@example.net' END,
       emailed_to = CASE WHEN emailed_to IS NULL OR emailed_to = '' THEN emailed_to
                         ELSE 'payer+' || left(md5(id::text), 10) || '@example.net' END,
       payer_name = CASE WHEN payer_name IS NULL OR payer_name = '' THEN payer_name
                         ELSE 'Payer ' || left(md5(id::text), 6) END;
-- Where an overdue-rates reminder was addressed.
UPDATE property.ar_dunning_action
   SET email = CASE WHEN email IS NULL OR email = '' THEN email
                    ELSE 'dunning+' || left(md5(id::text), 10) || '@example.net' END;
UPDATE property.ap_creditor
   SET email = CASE WHEN email IS NULL OR email = '' THEN email
                    ELSE 'creditor+' || left(md5(id::text), 10) || '@example.net' END,
       phone = CASE WHEN phone IS NULL OR phone = '' THEN phone
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END,
       orders_email = CASE WHEN orders_email IS NULL OR orders_email = '' THEN orders_email
                    ELSE 'orders+' || left(md5(id::text), 10) || '@example.net' END;
-- Build 46: where a purchase order was emailed, where a captured invoice came
-- from, and the officer told of a new request, each with the supplier's or
-- officer's address scrambled like the rest.
UPDATE property.po_send_log
   SET to_email = CASE WHEN to_email IS NULL OR to_email = '' THEN to_email ELSE 'orders+' || left(md5(id::text), 10) || '@example.net' END;
UPDATE property.ap_capture_item
   SET from_email = CASE WHEN from_email IS NULL OR from_email = '' THEN from_email ELSE 'invoices+' || left(md5(id::text), 10) || '@example.net' END;
UPDATE property.sr_officer_notice
   SET to_email = CASE WHEN to_email IS NULL OR to_email = '' THEN to_email ELSE 'officer+' || left(md5(id::text), 10) || '@example.net' END;
-- Where a tender invitation went: the supplier's address at the time, which
-- a resend uses, so it goes with the supplier's own.
UPDATE property.procurement_tender_invite
   SET email = CASE WHEN email IS NULL OR email = '' THEN email
                    ELSE 'tender+' || left(md5(id::text), 10) || '@example.net' END;
-- The address a community organisation invited a member by (build 42).
UPDATE property.cgrant_org_member
   SET invited_email = CASE WHEN invited_email IS NULL OR invited_email = '' THEN invited_email
                            ELSE 'member+' || left(md5(id::text), 10) || '@example.net' END;
-- A club's contact on a seasonal sportsground application (build 43).
UPDATE property.sg_application
   SET contact_email = CASE WHEN contact_email IS NULL OR contact_email = '' THEN contact_email
                            ELSE 'club+' || left(md5(id::text), 10) || '@example.net' END,
       contact_phone = CASE WHEN contact_phone IS NULL OR contact_phone = '' THEN contact_phone
                            ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END,
       contact_name = CASE WHEN contact_name IS NULL OR contact_name = '' THEN contact_name ELSE 'Club contact ' || left(md5(id::text), 6) END;
-- A driver's licence number on the fleet register (build 43).
UPDATE property.fleet_driver
   SET licence_number = CASE WHEN licence_number IS NULL OR licence_number = '' THEN licence_number ELSE 'TEST' || lpad(abs(hashtext(id::text) % 100000)::text, 5, '0') END,
       key_credential = NULL;
-- Where a survey invitation went (build 44), and a sub-brand's sender and reply addresses.
UPDATE property.svy_invitation
   SET to_address = CASE WHEN to_address IS NULL OR to_address = '' THEN to_address
                         WHEN to_address LIKE '%@%' THEN 'survey+' || left(md5(id::text), 10) || '@example.net'
                         ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
UPDATE property.sub_brand
   SET sender_address = CASE WHEN sender_address IS NULL OR sender_address = '' THEN sender_address ELSE 'brand+' || left(md5(id::text), 10) || '@example.net' END,
       reply_to = CASE WHEN reply_to IS NULL OR reply_to = '' THEN reply_to ELSE 'brandreply+' || left(md5(id::text), 10) || '@example.net' END;
-- A person sent a document to sign by email (build 45), and the bounce mailbox and sending domain for mail-outs.
UPDATE property.sign_party
   SET email = CASE WHEN email IS NULL OR email = '' THEN email ELSE 'signer+' || left(md5(id::text), 10) || '@example.net' END
 WHERE kind = 'email';
UPDATE property.community_settings
   SET bounce_mailbox = CASE WHEN bounce_mailbox IS NULL OR bounce_mailbox = '' THEN bounce_mailbox ELSE 'bounces+' || left(md5(id::text), 10) || '@example.net' END,
       seed_list = '{}';
UPDATE property.email_suppression
   SET address = 'suppressed+' || left(md5(address), 12) || '@example.net' WHERE address NOT LIKE '%@example.net';
-- An IT supplier's support address for its service levels (build 41), with the supplier's own.
UPDATE property.itsm_supplier_sla
   SET contact_email = CASE WHEN contact_email IS NULL OR contact_email = '' THEN contact_email
                            ELSE 'itsupport+' || left(md5(id::text), 10) || '@example.net' END;
-- A venue event's contact, and where its event orders were sent (M18), and
-- the staff address a scheduled report went to (BR-22).
UPDATE property.venue_event
   SET contact_email = CASE WHEN contact_email IS NULL OR contact_email = '' THEN contact_email
                            ELSE 'event+' || left(md5(id::text), 10) || '@example.net' END,
       contact_phone = CASE WHEN contact_phone IS NULL OR contact_phone = '' THEN contact_phone
                            ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
UPDATE property.venue_event_order
   SET sent_to = CASE WHEN sent_to IS NULL OR sent_to = '' THEN sent_to
                      ELSE 'order+' || left(md5(id::text), 10) || '@example.net' END;
UPDATE property.report_schedule_run
   SET email = CASE WHEN email IS NULL OR email = '' THEN email
                    ELSE 'report+' || left(md5(id::text), 10) || '@example.net' END;
-- The officer a developer contributions alert was emailed to (DC-14).
UPDATE property.contribution_alert_sent
   SET email = CASE WHEN email IS NULL OR email = '' THEN email
                    ELSE 'dcalert+' || left(md5(id::text), 10) || '@example.net' END;
-- A prosecution's defendant address (WP13.11).
UPDATE property.prosecution
   SET defendant_address = CASE WHEN defendant_address IS NULL OR defendant_address = '' THEN defendant_address
                                ELSE 'Test address ' || left(md5(id::text), 6) END;
-- Bushfire brigade volunteers: their contact details, next of kin and medical
-- information (WP13.20). A test copy that kept these could ring a real member.
UPDATE property.volunteer
   SET email = CASE WHEN email IS NULL OR email = '' THEN email
                    ELSE 'volunteer+' || left(md5(id::text), 10) || '@example.net' END,
       phone = CASE WHEN phone IS NULL OR phone = '' THEN phone
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END,
       address = CASE WHEN address IS NULL OR address = '' THEN address
                      ELSE 'Test address ' || left(md5(id::text), 6) END,
       next_of_kin_name = CASE WHEN next_of_kin_name IS NULL OR next_of_kin_name = '' THEN next_of_kin_name
                               ELSE 'Next of kin ' || left(md5(id::text), 4) END,
       next_of_kin_phone = CASE WHEN next_of_kin_phone IS NULL OR next_of_kin_phone = '' THEN next_of_kin_phone
                                ELSE '0491571' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
UPDATE property.volunteer_medical SET information = NULL WHERE information IS NOT NULL;
-- A new starter's own details (WP09.02): tax file number, bank account and an
-- emergency contact. None of it has any business in a test copy.
UPDATE property.new_starter_entry
   SET tfn = NULL, bank_bsb = NULL, bank_account_number = NULL, bank_account_name = NULL,
       super_member_number = NULL, token_nonce = NULL,
       link_sent_to = CASE WHEN link_sent_to IS NULL OR link_sent_to = '' THEN link_sent_to
                           ELSE 'starter+' || left(md5(id::text), 10) || '@example.net' END,
       emergency_name = CASE WHEN emergency_name IS NULL OR emergency_name = '' THEN emergency_name
                             ELSE 'Contact ' || left(md5(id::text), 4) END,
       emergency_phone = CASE WHEN emergency_phone IS NULL OR emergency_phone = '' THEN emergency_phone
                              ELSE '0491572' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
UPDATE property.hr_letter
   SET sent_to = CASE WHEN sent_to IS NULL OR sent_to = '' THEN sent_to
                      ELSE 'candidate+' || left(md5(id::text), 10) || '@example.net' END;
-- THE MANAGING AGENT ON A BUILDING WITH A FIRE SAFETY SCHEDULE. Most annual
-- fire safety statements arrive from a strata or building manager rather than
-- from the owner on the title, so this column holds the working email address
-- of a real person at a real firm, and it is the address every reminder for
-- that building goes to. A refreshed copy that kept it is a copy that can send
-- a council's overdue notice to somebody's actual inbox from a test machine.
UPDATE property.fire_safety_building
   SET agent_email = CASE WHEN agent_email IS NULL OR agent_email = '' THEN agent_email
                    ELSE 'agent+' || left(md5(id::text), 10) || '@example.net' END;
-- ---------------------------------------------------------------------------
-- THE THREE REGISTERS. None of these columns is named in a way the coverage
-- check looks for (they end in _contact and _address rather than in _email or
-- _phone), and they are scrambled anyway, because what is in them is a living
-- resident's telephone number and postal address: the family who hold a right
-- of burial, the person who arranged a funeral, the tenant of a council hall.
-- The funeral director's number is a business one and goes with them, because a
-- test environment that rang a real funeral director would be worse than one
-- that rang a resident.
--
-- THE DECEASED'S OWN DETAILS ARE NOT TOUCHED. The register of interments is
-- retained as a State archive and a test refresh is not the place to start
-- rewriting it; the name in it is a deceased person's, which is not personal
-- information under the Privacy and Personal Information Protection Act, and a
-- council testing the register needs to be able to search for a real name in it.
-- ---------------------------------------------------------------------------
UPDATE property.cemetery_right
   SET holder_contact = CASE WHEN holder_contact IS NULL OR holder_contact = '' THEN holder_contact
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END,
       holder_address = CASE WHEN holder_address IS NULL OR holder_address = '' THEN holder_address
                    ELSE (abs(hashtext(id::text) % 400) + 1)::text || ' Example Street, Testville NSW 2999' END;
UPDATE property.cemetery_interment
   SET applicant_contact = CASE WHEN applicant_contact IS NULL OR applicant_contact = '' THEN applicant_contact
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END,
       funeral_director_contact = CASE WHEN funeral_director_contact IS NULL OR funeral_director_contact = '' THEN funeral_director_contact
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END,
       last_address = CASE WHEN last_address IS NULL OR last_address = '' THEN last_address
                    ELSE (abs(hashtext(id::text) % 400) + 1)::text || ' Example Street, Testville NSW 2999' END;
UPDATE property.lease_agreement
   SET lessee_contact = CASE WHEN lessee_contact IS NULL OR lessee_contact = '' THEN lessee_contact
                    ELSE 'lessee+' || left(md5(id::text), 10) || '@example.net' END;
UPDATE property.hardship_application
   SET contact_email = CASE WHEN contact_email IS NULL OR contact_email = '' THEN contact_email
                    ELSE 'hardship+' || left(md5(id::text), 10) || '@example.net' END,
       contact_phone = CASE WHEN contact_phone IS NULL OR contact_phone = '' THEN contact_phone
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
UPDATE property.stp_payer
   SET contact_email = CASE WHEN contact_email IS NULL OR contact_email = '' THEN contact_email
                    ELSE 'payer+' || left(md5(id::text), 10) || '@example.net' END,
       contact_phone = CASE WHEN contact_phone IS NULL OR contact_phone = '' THEN contact_phone
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
-- ---------------------------------------------------------------------------
-- SERVICE REQUESTS, DEVELOPMENT, VENUES, WASTE AND THE RANGE
--
-- The officer_email columns are the council's own staff again, reached through
-- a different door. A contractor or a referral body is a small business, which
-- for a sole trader is a person's own address and their own mobile.
-- ---------------------------------------------------------------------------
UPDATE property.service_request
   SET officer_email = CASE WHEN officer_email IS NULL OR officer_email = '' THEN officer_email
                    ELSE 'officer+' || left(md5(id::text), 10) || '@example.net' END;
UPDATE property.sr_request_type
   SET actioning_officer_email = CASE WHEN actioning_officer_email IS NULL OR actioning_officer_email = '' THEN actioning_officer_email
                    ELSE 'actioning+' || left(md5(id::text), 10) || '@example.net' END,
       responsible_email       = CASE WHEN responsible_email IS NULL OR responsible_email = '' THEN responsible_email
                    ELSE 'responsible+' || left(md5(id::text), 10) || '@example.net' END;
UPDATE property.sr_workflow_step
   SET officer_email = CASE WHEN officer_email IS NULL OR officer_email = '' THEN officer_email
                    ELSE 'step+' || left(md5(id::text), 10) || '@example.net' END;
UPDATE property.sr_action_group
   SET email = CASE WHEN email IS NULL OR email = '' THEN email
                    ELSE 'group+' || left(md5(id::text), 10) || '@example.net' END;
UPDATE property.sr_vendor
   SET email = CASE WHEN email IS NULL OR email = '' THEN email
                    ELSE 'vendor+' || left(md5(id::text), 10) || '@example.net' END,
       phone = CASE WHEN phone IS NULL OR phone = '' THEN phone
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
UPDATE property.da_party
   SET email = CASE WHEN email IS NULL OR email = '' THEN email
                    ELSE 'party+' || left(md5(id::text), 10) || '@example.net' END,
       phone = CASE WHEN phone IS NULL OR phone = '' THEN phone
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
UPDATE property.da_referral_body
   SET email = CASE WHEN email IS NULL OR email = '' THEN email
                    ELSE 'referral+' || left(md5(id::text), 10) || '@example.net' END;
-- The other authorities a request can be SENT ON to, and the record of the ones
-- that were. Scrambled for exactly the reason the referral bodies above are, and
-- the principle is the one stated with the exemptions at the top of this file: a
-- column is scrambled when an exercise in test could send to it. The register's
-- phone numbers are exempt because nothing in this product dials; these two are
-- not, because "Send this request to them" emails them. A council rehearsing a
-- referral in test sees the outbound gate refuse it, which is what it should be
-- rehearsing, and a real water authority is never in the recipient field while
-- somebody is practising.
UPDATE property.external_authority
   SET email = CASE WHEN email IS NULL OR email = '' THEN email
                    ELSE 'authority+' || left(md5(id::text), 10) || '@example.net' END;
-- The historic sends. The ROW is the council's record that it disclosed
-- something to a third party and it is kept, as it is through a resident
-- erasure; it is the recipient address that is replaced, so a restored copy
-- cannot be made to send a chase-up to the real organisation.
-- Written in the same CASE shape as every statement around it even though the
-- column is NOT NULL. The shape is the file's convention and it is what the
-- environment suite reads to decide a column is covered, so a one-off spelling
-- here would be a column that looks scrambled and is not counted as one.
UPDATE property.sr_referral_send
   SET to_email = CASE WHEN to_email IS NULL OR to_email = '' THEN to_email
                    ELSE 'authority+' || left(md5(authority_id::text), 10) || '@example.net' END;
UPDATE property.venue
   SET contact_email = CASE WHEN contact_email IS NULL OR contact_email = '' THEN contact_email
                    ELSE 'venue+' || left(md5(id::text), 10) || '@example.net' END,
       contact_phone = CASE WHEN contact_phone IS NULL OR contact_phone = '' THEN contact_phone
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
UPDATE property.venue_booking
   SET contact_phone = CASE WHEN contact_phone IS NULL OR contact_phone = '' THEN contact_phone
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
UPDATE property.waste_booking
   SET contact_phone = CASE WHEN contact_phone IS NULL OR contact_phone = '' THEN contact_phone
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
UPDATE property.range_coach
   SET email = CASE WHEN email IS NULL OR email = '' THEN email
                    ELSE 'coach+' || left(md5(id::text), 10) || '@example.net' END,
       phone = CASE WHEN phone IS NULL OR phone = '' THEN phone
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
-- Ticket buyers: an order made at the box office or in the app, and a sale pulled
-- in from another ticketing platform. The order is the record of the sale and is
-- kept; the email and phone it was made with are replaced, so rehearsing a
-- refund or a resend in test can never reach the real buyer.
UPDATE property.ticket_order
   SET buyer_email = CASE WHEN buyer_email IS NULL OR buyer_email = '' THEN buyer_email
                    ELSE 'ticket+' || left(md5(id::text), 10) || '@example.net' END,
       buyer_phone = CASE WHEN buyer_phone IS NULL OR buyer_phone = '' THEN buyer_phone
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
UPDATE property.ticket_external_sale
   SET buyer_email = CASE WHEN buyer_email IS NULL OR buyer_email = '' THEN buyer_email
                    ELSE 'ticket+' || left(md5(id::text), 10) || '@example.net' END;
-- A volunteer application carries the applicant's own email and phone (21c).
-- Replaced, so a test of an acceptance can never reach the real applicant.
UPDATE property.volunteer_application
   SET email = CASE WHEN email IS NULL OR email = '' THEN email
                    ELSE 'volunteer+' || left(md5(id::text), 10) || '@example.net' END,
       phone = CASE WHEN phone IS NULL OR phone = '' THEN phone
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
-- An animal change of owner carries the new owner's email (21d). Replaced, so a
-- test of a transfer can never reach the real person.
UPDATE property.animal_request
   SET new_owner_email = CASE WHEN new_owner_email IS NULL OR new_owner_email = '' THEN new_owner_email
                    ELSE 'animal+' || left(md5(id::text), 10) || '@example.net' END;
-- Complaints carry a contact email and phone of their own, and a sent letter
-- carries the address it went to. Replaced, so a test of a complaint
-- acknowledgement or a letter can never reach the real person.
UPDATE property.complaint
   SET contact_email = CASE WHEN contact_email IS NULL OR contact_email = '' THEN contact_email
                    ELSE 'complaint+' || left(md5(id::text), 10) || '@example.net' END,
       contact_phone = CASE WHEN contact_phone IS NULL OR contact_phone = '' THEN contact_phone
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
UPDATE property.letter_sent
   SET to_address = CASE WHEN to_address IS NULL OR to_address = '' THEN to_address
                    ELSE 'letter+' || left(md5(id::text), 10) || '@example.net' END;
-- ---------------------------------------------------------------------------
-- REGISTERED DEVICES
-- ---------------------------------------------------------------------------
-- Push subscriptions and device tokens are ADDRESSES, and a restored one still
-- addresses the resident's real phone. Nothing can reach them (outbound is
-- blocked) but there is no reason at all for a scrambled copy to keep them, and
-- deleting them makes the copy safe by itself rather than safe because of a
-- setting. Residents in test simply have no devices registered, which is the
-- correct state for a system nobody has installed the app against.
DELETE FROM platform.push_subscription;
DELETE FROM platform.push_device;
-- ---------------------------------------------------------------------------
-- THE SENT COPIES OF EMAILS (migration 0276)
-- ---------------------------------------------------------------------------
-- EMPTIED, not scrambled, and this is the one block in the file where that is
-- the only defensible answer.
--
-- Everything above rewrites a contact detail and leaves the record standing,
-- because the record is what a test environment is FOR: an officer rehearsing a
-- rates run needs the rates run, not the ratepayer's telephone number. This
-- archive is different in kind. It is the full text of the council's
-- correspondence with named residents - "Dear Mrs Jean, the pothole outside 9
-- Poplar Avenue has been repaired" - held as rendered HTML in a text column,
-- with whatever was attached to it. Scrambling to_address and from_email would
-- leave every word of that behind and produce a copy that LOOKED handled, which
-- is worse than one that obviously is not.
--
-- Nothing in a test environment needs it. An officer rehearsing a send is
-- testing the send; the archive of what production sent last March is evidence,
-- and evidence belongs in production. A council handing a scrambled copy to an
-- implementation partner would otherwise be handing over its entire outgoing
-- correspondence file with it.
--
-- In this order: the messages first (property.communication.sent_message_id is
-- ON DELETE SET NULL, so the resident's timeline entries survive and simply have
-- no copy to open - exactly what they look like on a build older than 0276),
-- then the attachments they cascade to anyway, then the bodies, which nothing
-- references once the messages are gone.
DELETE FROM property.sent_message;
DELETE FROM property.sent_message_attachment;
DELETE FROM property.sent_message_part;
COMMIT;
"@
  # `2>$null` rather than `2>&1`: the output is discarded either way, and
  # capturing a native command's stderr while $ErrorActionPreference is 'Stop'
  # makes any line psql writes a TERMINATING error in Windows PowerShell 5.1.
  # That would kill the script here with a stack trace instead of reaching the
  # red block below, which is the one message an operator must not miss - the
  # copy still holds the real contact register.
  $sql | & $psql --dbname="$testUrl" -v ON_ERROR_STOP=1 2>$null | Out-Null
  if ($LASTEXITCODE -ne 0) {
    & $psql --dbname="$testUrl" -c "UPDATE platform.environment_refresh SET finished_at=now(), outcome='failed', detail='contact scramble failed' WHERE finished_at IS NULL" 2>$null | Out-Null
    Write-Host "`n  ================================================================" -ForegroundColor Red
    Write-Host "   THE SCRAMBLE FAILED. THE COPY STILL HOLDS REAL CONTACT DETAILS." -ForegroundColor Red
    Write-Host "  ================================================================" -ForegroundColor Red
    Write-Host "   Nothing can be sent from it - outbound is blocked either way -"  -ForegroundColor Red
    Write-Host "   but it is not the copy you asked for. Do not hand it to anybody"  -ForegroundColor Red
    Write-Host "   outside the council until this has been sorted out.`n"            -ForegroundColor Red
    $env:DATABASE_URL = $saved
    exit 1
  }
  Write-Host "  Every email address and mobile number in the copy has been replaced:" -ForegroundColor Green
  Write-Host "  residents, their contacts, their portal logins, staff, job applicants," -ForegroundColor Green
  Write-Host "  councillors, consultation participants, debtors, creditors, contractors," -ForegroundColor Green
  Write-Host "  and the stored record of which address each notice was sent to." -ForegroundColor Green
  Write-Host "  Registered devices have been removed." -ForegroundColor Green
  # NAMES, POSTAL ADDRESSES AND IDENTITY NUMBERS (BR-E05). Same rule as above:
  # every assignment is written `column = CASE ... END`.
  $identitySql = @"
BEGIN;
-- ---------------------------------------------------------------------------
-- NAMES, POSTAL ADDRESSES AND IDENTITY NUMBERS (BR-E05)
--
-- The block above makes the copy safe to EXERCISE: nothing in it can reach a
-- real mailbox or phone. This one makes it safe to SHOW: a partner, a trainer
-- or a tester looking at the copy sees invented people, not the council's
-- residents. Each person keeps a consistent invented name, derived from their
-- own record id, so the same resident reads as the same person on every screen.
--
-- Left real on purpose: the property register (lots, streets, property
-- addresses), because rates, waste and every map depend on it and it is the
-- council's register of land, not of people; organisations' names; councillors,
-- whose names are public; and staff sign-in names and display names, so staff
-- can still sign in and recognise each other. Free text an officer typed (a
-- request description, a note) is not rewritten, because no rule can find a
-- name inside a sentence; the test environment is still protected by the
-- outbound block and its own access control.
-- ---------------------------------------------------------------------------
UPDATE property.customer
   SET first_name   = CASE WHEN kind <> 'person' THEN first_name ELSE 'Test' END,
       middle_names = CASE WHEN kind <> 'person' THEN middle_names ELSE NULL END,
       last_name    = CASE WHEN kind <> 'person' THEN last_name ELSE 'Resident ' || upper(left(md5(id::text), 6)) END,
       full_name    = CASE WHEN kind <> 'person' THEN full_name ELSE 'Test Resident ' || upper(left(md5(id::text), 6)) END,
       postal_line1 = CASE WHEN postal_line1 IS NULL OR postal_line1 = '' THEN postal_line1
                           ELSE (abs(hashtext(id::text)) % 400 + 1)::text || ' Example Street' END,
       postal_line2 = CASE WHEN postal_line2 IS NULL THEN postal_line2 ELSE NULL END,
       postal_dpid  = CASE WHEN postal_dpid IS NULL THEN postal_dpid ELSE NULL END,
       postal_barcode = CASE WHEN postal_barcode IS NULL THEN postal_barcode ELSE NULL END,
       postal_barcode_fcc = CASE WHEN postal_barcode_fcc IS NULL THEN postal_barcode_fcc ELSE NULL END;
UPDATE property.customer_contact
   SET name = CASE WHEN name IS NULL OR name = '' THEN name ELSE 'Contact ' || upper(left(md5(id::text), 6)) END;
UPDATE property.ar_debtor d
   SET name = CASE WHEN d.customer_id IS NOT NULL THEN coalesce((SELECT c.full_name FROM property.customer c WHERE c.id = d.customer_id), d.name)
                   ELSE d.name END,
       postal_line1 = CASE WHEN d.postal_line1 IS NULL OR d.postal_line1 = '' OR d.customer_id IS NULL THEN d.postal_line1
                           ELSE (abs(hashtext(d.id::text)) % 400 + 1)::text || ' Example Street' END,
       postal_line2 = CASE WHEN d.customer_id IS NULL THEN d.postal_line2 ELSE NULL END;
UPDATE property.employee
   SET first_name = CASE WHEN first_name IS NULL THEN first_name ELSE 'Staff' END,
       last_name  = CASE WHEN last_name IS NULL THEN last_name ELSE 'Member ' || upper(left(md5(id::text), 6)) END,
       preferred_name = CASE WHEN preferred_name IS NULL THEN preferred_name ELSE NULL END,
       tfn = CASE WHEN tfn IS NULL OR tfn = '' THEN tfn ELSE '000000000' END,
       bank_bsb = CASE WHEN bank_bsb IS NULL OR bank_bsb = '' THEN bank_bsb ELSE '000-000' END,
       bank_account_number = CASE WHEN bank_account_number IS NULL OR bank_account_number = '' THEN bank_account_number
                                  ELSE lpad((abs(hashtext(id::text)) % 100000000)::text, 8, '0') END,
       bank_account_name = CASE WHEN bank_account_name IS NULL OR bank_account_name = '' THEN bank_account_name
                                ELSE 'Staff Member ' || upper(left(md5(id::text), 6)) END,
       home_address_line1 = CASE WHEN home_address_line1 IS NULL OR home_address_line1 = '' THEN home_address_line1
                                 ELSE (abs(hashtext(id::text)) % 400 + 1)::text || ' Example Street' END,
       home_address_line2 = NULL;
UPDATE property.stp_lodgement
   SET message_masked = '(removed from a scrambled copy)', ato_response = NULL;
UPDATE property.applicant
   SET first_name = CASE WHEN first_name IS NULL THEN first_name ELSE 'Job' END,
       last_name  = CASE WHEN last_name IS NULL THEN last_name ELSE 'Applicant ' || upper(left(md5(id::text), 6)) END;
UPDATE property.community_contact
   SET first_name = CASE WHEN first_name IS NULL OR first_name = '' THEN first_name ELSE 'Community' END,
       surname    = CASE WHEN surname IS NULL OR surname = '' THEN surname ELSE 'Contact ' || upper(left(md5(id::text), 6)) END,
       address_line1 = CASE WHEN address_line1 IS NULL OR address_line1 = '' THEN address_line1
                            ELSE (abs(hashtext(id::text)) % 400 + 1)::text || ' Example Street' END,
       address_line2 = CASE WHEN address_line2 IS NULL THEN address_line2 ELSE NULL END;
UPDATE property.engagement_participant
   SET full_name = CASE WHEN full_name IS NULL OR full_name = '' THEN full_name ELSE 'Participant ' || upper(left(md5(id::text), 6)) END;
UPDATE property.range_coach
   SET full_name = CASE WHEN full_name IS NULL OR full_name = '' THEN full_name ELSE 'Coach ' || upper(left(md5(id::text), 6)) END;
UPDATE property.range_household_member
   SET full_name = CASE WHEN full_name IS NULL OR full_name = '' THEN full_name ELSE 'Household Member ' || upper(left(md5(id::text), 6)) END,
       date_of_birth = CASE WHEN date_of_birth IS NULL THEN date_of_birth ELSE make_date(extract(year FROM date_of_birth)::int, 1, 1) END,
       medical_notes = CASE WHEN medical_notes IS NULL OR medical_notes = '' THEN medical_notes ELSE NULL END,
       emergency_contact = CASE WHEN emergency_contact IS NULL OR emergency_contact = '' THEN emergency_contact ELSE NULL END;
UPDATE property.hardship_application
   SET applicant = CASE WHEN applicant IS NULL OR applicant = '' THEN applicant ELSE 'Hardship Applicant ' || upper(left(md5(id::text), 6)) END,
       postal_address = CASE WHEN postal_address IS NULL OR postal_address = '' THEN postal_address
                             ELSE (abs(hashtext(id::text)) % 400 + 1)::text || ' Example Street' END,
       declaration_name = CASE WHEN declaration_name IS NULL OR declaration_name = '' THEN declaration_name ELSE 'Hardship Applicant ' || upper(left(md5(id::text), 6)) END,
       pensioner_card_number = CASE WHEN pensioner_card_number IS NULL OR pensioner_card_number = '' THEN pensioner_card_number ELSE NULL END,
       centrelink_reference = CASE WHEN centrelink_reference IS NULL OR centrelink_reference = '' THEN centrelink_reference ELSE NULL END;
UPDATE property.da_party d
   SET name = CASE WHEN d.name IS NULL OR d.name = '' THEN d.name
                   WHEN d.customer_id IS NOT NULL THEN coalesce((SELECT c.full_name FROM property.customer c WHERE c.id = d.customer_id), d.name)
                   ELSE d.name END,
       licence_number = CASE WHEN licence_number IS NULL OR licence_number = '' THEN licence_number ELSE NULL END;
UPDATE property.infringement_nomination
   SET nominated_name = CASE WHEN nominated_name IS NULL OR nominated_name = '' THEN nominated_name ELSE 'Nominated Driver ' || upper(left(md5(id::text), 6)) END,
       nominated_address = CASE WHEN nominated_address IS NULL OR nominated_address = '' THEN nominated_address
                                ELSE (abs(hashtext(id::text)) % 400 + 1)::text || ' Example Street' END,
       licence_number = CASE WHEN licence_number IS NULL OR licence_number = '' THEN licence_number ELSE NULL END;
UPDATE platform.login_event
   SET full_name = CASE WHEN full_name IS NULL THEN full_name ELSE NULL END;
COMMIT;
"@
  $identitySql | & $psql --dbname="$testUrl" -v ON_ERROR_STOP=1 2>$null | Out-Null
  if ($LASTEXITCODE -ne 0) {
    & $psql --dbname="$testUrl" -c "UPDATE platform.environment_refresh SET finished_at=now(), outcome='failed', detail='name and address masking failed' WHERE finished_at IS NULL" 2>$null | Out-Null
    Write-Host "`n  ================================================================" -ForegroundColor Red
    Write-Host "   NAME AND ADDRESS MASKING FAILED. THE COPY STILL HOLDS REAL NAMES." -ForegroundColor Red
    Write-Host "  ================================================================" -ForegroundColor Red
    Write-Host "   Contact details were replaced, so nothing can reach a resident,"  -ForegroundColor Red
    Write-Host "   but do not show this copy to anybody outside the council until"  -ForegroundColor Red
    Write-Host "   this has been sorted out.`n"                                       -ForegroundColor Red
    $env:DATABASE_URL = $saved
    exit 1
  }
  Write-Host "  Residents, their contacts, staff, applicants and other people now carry" -ForegroundColor Green
  Write-Host "  invented names and postal addresses; tax file numbers, staff bank details," -ForegroundColor Green
  Write-Host "  licence and concession card numbers are removed. Property addresses," -ForegroundColor Green
  Write-Host "  organisations and councillors are kept." -ForegroundColor Green
} else {
  Write-Host "  Kept, unchanged." -ForegroundColor Green
  Write-Host "  This copy holds the council's real contact register. It is protected by" -ForegroundColor Yellow
  Write-Host "  the outbound block, not by the data being harmless - so treat access to" -ForegroundColor Yellow
  Write-Host "  the test environment the way you treat access to production." -ForegroundColor Yellow
}

# ---- 9. Close the record and say what happened ------------------------------
#
# The exit code is CHECKED, because a refresh record that is never closed wedges
# every future refresh. Migration 0237 carries a partial unique index that allows
# only one unfinished row, so a row left open here makes the next Refresh-Test.bat
# fail at the INSERT above, with a message about another refresh already running
# that would be simply untrue. The refresh itself has worked at this point, so
# this is not a failure to stop on - it is a failure to say out loud, with the
# statement that fixes it.
& $psql --dbname="$testUrl" -v ON_ERROR_STOP=1 -c "UPDATE platform.environment_refresh SET finished_at=now(), outcome='ok' WHERE finished_at IS NULL" 2>$null | Out-Null
$closeCode = $LASTEXITCODE
$env:DATABASE_URL = $saved

if ($closeCode -ne 0) {
  Write-Host "`n  ------------------------------------------------------------" -ForegroundColor Yellow
  Write-Host "   THE REFRESH WORKED, BUT ITS RECORD COULD NOT BE CLOSED."       -ForegroundColor Yellow
  Write-Host "  ------------------------------------------------------------" -ForegroundColor Yellow
  Write-Host "   The test environment below is fine and ready to use. What is"  -ForegroundColor Yellow
  Write-Host "   left behind is one row saying this refresh never finished, and" -ForegroundColor Yellow
  Write-Host "   the database allows only one of those - so the NEXT refresh"    -ForegroundColor Yellow
  Write-Host "   will be refused, and the message it gives will say another"     -ForegroundColor Yellow
  Write-Host "   refresh is running, which will not be true."                    -ForegroundColor Yellow
  Write-Host ""
  Write-Host "   Run this against the TEST database to clear it:"                -ForegroundColor Yellow
  Write-Host "     UPDATE platform.environment_refresh"                          -ForegroundColor Yellow
  Write-Host "        SET finished_at = now(), outcome = 'ok'"                   -ForegroundColor Yellow
  Write-Host "      WHERE finished_at IS NULL;"                                  -ForegroundColor Yellow
  Write-Host "  ------------------------------------------------------------"  -ForegroundColor Yellow
}

Write-Host "`n[6/6] Done." -ForegroundColor Green
Write-Host "`n  ==============================================================" -ForegroundColor Green
Write-Host "   THE $targetLabel ENVIRONMENT NOW HOLDS A COPY OF PRODUCTION."   -ForegroundColor Green
Write-Host "  ==============================================================" -ForegroundColor Green
Write-Host "   Source          : $prodDbName"
Write-Host "   Backup used     : $([System.IO.Path]::GetFileName($dump))"
Write-Host "   Contact details : $($Contacts.ToUpper())"
Write-Host "   Taken at        : $Point"
Write-Host ""
Write-Host "   Nothing sent from the test environment will reach a real person:" -ForegroundColor Yellow
Write-Host "   no email, no text messages, no push alerts, no card payments."    -ForegroundColor Yellow
Write-Host "   Everything it would have sent is counted, and Administration -"   -ForegroundColor Yellow
Write-Host "   System Health can tell you how many."                             -ForegroundColor Yellow
Write-Host ""
Write-Host "   Attachments (photographs, certificates, documents) are NOT copied." -ForegroundColor Yellow
Write-Host "   The test environment must never write to the production attachment" -ForegroundColor Yellow
Write-Host "   store, so a file uploaded since the last store copy will show as"   -ForegroundColor Yellow
Write-Host "   missing in test. That is expected. RUNBOOK section 7.3."            -ForegroundColor Yellow
Write-Host ""
Write-Host "   Start it with $targetStart."                                      -ForegroundColor Green
Write-Host "  ==============================================================`n" -ForegroundColor Green
