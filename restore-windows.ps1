# =============================================================================
# LGERP - restore the database from a backup file.
#
# A backup nobody has ever restored is a hope, not a plan. This is the other
# half of backup-windows.ps1, and it is worth running once on a spare database
# BEFORE you need it - that is the only way to find out that your backups work.
#
#   Restore.bat                                  -> pick from .\backups
#   powershell -File restore-windows.ps1 -File D:\backups\lgerp_2026-09-02_0200.dump
#   powershell -File restore-windows.ps1 -File ... -Into lgerp_restore_test
#
# -Into restores into a DIFFERENT database, which is how you test a backup
# without touching the live one. Without it, this REPLACES the contents of the
# live database and says so, twice, before doing anything.
#
# -----------------------------------------------------------------------------
# THE MIRROR PROBLEM: A RESTORE IS NO LONGER ONE THING
# -----------------------------------------------------------------------------
# While attachments are stored in the database, this script is the whole restore
# and it cannot be half-right. Once ATTACHMENT_STORAGE moves the bytes to a
# share or a bucket, restoring the database puts the ROWS back to Tuesday and
# leaves the FILES wherever they are - which is usually Thursday. The result is
# rows pointing at photographs that do not exist, and files nothing references,
# and neither announces itself.
#
# So after every restore this script asks the RESTORED database whether it
# expects files it does not contain, and:
#
#   * if the backup folder has an `attachments` copy beside the dump (this is
#     what backup-windows.ps1 writes), it offers to put that back too;
#   * if it does not, it says loudly what is missing and exits 2, so nobody
#     walks away believing the restore is finished when it is not.
#
# AND THE TRAP THAT CATCHES PEOPLE WITH -Into: a test restore SHARES THE LIVE
# ATTACHMENT STORE. The scratch database does not reference the files uploaded
# since the backup, so a consistency check against it will call the LIVE
# council's photographs orphans. Never let a test restore write to, tidy up or
# relocate the attachment store - this script will not, and neither should you.
# =============================================================================
param(
  [string]$File = '',
  [string]$Into = '',
  # Put the attachment files back as well as the database, from the `attachments`
  # folder beside the dump. Ignored (and refused) for -Into, because a test
  # restore shares the live store.
  [switch]$RestoreAttachments,
  # Do not prompt about the attachment files at all. For an unattended run that
  # has already decided how the store is handled.
  [switch]$SkipAttachments
)
$ErrorActionPreference = 'Stop'
# See the note in backup-windows.ps1: under PowerShell 7.4+ a non-zero exit from
# a native command becomes a terminating error, which would make every
# `if ($LASTEXITCODE -ne 0)` below unreachable and replace a sentence written for
# the operator with a stack trace.
if ($PSVersionTable.PSVersion.Major -ge 7) { $PSNativeCommandUseErrorActionPreference = $false }
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location -LiteralPath $root

Write-Host "===================================================" -ForegroundColor Magenta
Write-Host " LGERP - Restore from backup"                        -ForegroundColor Magenta
Write-Host "===================================================" -ForegroundColor Magenta

if (-not (Test-Path -LiteralPath "$root\local-config.ps1")) {
  Write-Host "`n  local-config.ps1 not found. Please run Setup.bat first.`n" -ForegroundColor Red
  exit 1
}
. "$root\local-config.ps1"
if (-not $env:DATABASE_URL) { Write-Host "`n  DATABASE_URL is not set.`n" -ForegroundColor Red; exit 1 }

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

# Choose a file if one was not named.
if (-not $File) {
  $dir = Join-Path $root 'backups'
  $files = @(Get-ChildItem -LiteralPath $dir -Filter 'lgerp_*.dump' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending)
  if (-not $files -or $files.Count -eq 0) {
    Write-Host "`n  No backups found in $dir." -ForegroundColor Red
    Write-Host "  Run Backup.bat first, or point at a file:  Restore.bat -File <path>`n"
    exit 1
  }
  Write-Host "`n  Backups available:`n"
  for ($i = 0; $i -lt $files.Count; $i++) {
    $f = $files[$i]
    "{0,3}. {1}   {2}   {3} MB" -f ($i + 1), $f.Name, $f.LastWriteTime.ToString('yyyy-MM-dd HH:mm'), [math]::Round($f.Length / 1MB, 1) | Write-Host
  }
  $pick = Read-Host "`n  Which one? (1-$($files.Count), or Enter to cancel)"
  if (-not $pick) { Write-Host "  Cancelled.`n"; exit 0 }
  $n = 0
  if (-not [int]::TryParse($pick, [ref]$n) -or $n -lt 1 -or $n -gt $files.Count) { Write-Host "`n  Not a valid choice.`n" -ForegroundColor Red; exit 1 }
  $File = $files[$n - 1].FullName
}
if (-not (Test-Path -LiteralPath $File)) { Write-Host "`n  No such file: $File`n" -ForegroundColor Red; exit 1 }

# Work out which database we are about to write into.
$uri = [System.Uri]$env:DATABASE_URL
$liveDb = $uri.AbsolutePath.TrimStart('/')
$targetDb = if ($Into) { $Into } else { $liveDb }
$targetUrl = $env:DATABASE_URL
if ($Into) {
  $b = [System.UriBuilder]$env:DATABASE_URL
  $b.Path = "/$Into"
  $targetUrl = $b.Uri.AbsoluteUri
}

Write-Host "`n  Restoring:  $File"
Write-Host "  Into:       $targetDb"

# =============================================================================
# NOTHING FROM A TEST ENVIRONMENT MAY EVER BE WRITTEN OVER PRODUCTION.
# =============================================================================
# Once a council runs a test environment beside the real one, the `backups`
# folder holds dumps of both, and the mistake this script has always been careful
# about acquires a new and much worse form:
#
#     picking the wrong line out of the list, and replacing the council's LIVE
#     register with a copy of it - a copy missing every payment, every service
#     request and every rate adjustment made since it was taken.
#
# The two prompts below are the strongest thing a script can do about "are you
# sure?", and they are not enough here, because the operator answering them IS
# sure: they mean to restore, they have simply picked the wrong file.
# Confirmation cannot catch that. Only knowing what the file is can.
#
# backup-windows.ps1 puts the environment in the name of any non-production dump
# (`lgerp_test_2026-09-10_020000.dump`); production keeps the historic `lgerp_`
# form. So the direction is readable from the name, and this refuses outright
# rather than asking a third time. There is deliberately NO -Force switch: a
# council that genuinely wants test data in production can rename the file, which
# is an act somebody has to think about and which leaves the renamed file behind
# as evidence of what was done.
#
# It applies only WITHOUT -Into. Restoring a test dump into a scratch database is
# fine, and is how a backup gets verified.
#
# THE ALPHABET IN THIS PATTERN IS PART OF THE REFUSAL, not a detail of it. It
# used to be [a-z0-9-], while backup-windows.ps1 put the raw lower-cased value of
# LGERP_ENVIRONMENT into the file name with nothing removed. A council that named
# their environments 'pre_prod' or 'user acceptance' got a dump this pattern
# could not match, so it read as production, so the refusal below never fired -
# on exactly the council careful enough to name their environments at all.
# backup-windows.ps1 now sanitises the value to [a-z0-9-] so the two cannot
# disagree; this is widened as well, to recognise the names older builds wrote.
$fileEnv = ''
$fileMatch = [regex]::Match([System.IO.Path]::GetFileName($File), '^lgerp_([a-z0-9 _-]+)_\d{4}-\d{2}-\d{2}_\d{6}\.dump$')
if ($fileMatch.Success) { $fileEnv = $fileMatch.Groups[1].Value.Trim().ToLower() }

# A DUMP WHOSE OWN NAME SAYS PRODUCTION IS A PRODUCTION DUMP, AND MUST NOT BE
# REFUSED. Only a NON-production name is a reason to refuse.
#
# Those files exist. Earlier builds put the raw value of LGERP_ENVIRONMENT into
# the name with nothing removed, so any install that spelled it 'production'
# with a stray space, or whose value simply was not one this list recognised at
# the time, has a backups folder full of lgerp_production_<stamp>.dump. Renaming
# them on the way in is not possible - they are on somebody's off-site copy - and
# refusing them would mean a council's real backup being turned away by the
# safety check, on the one day it matters.
if ($fileEnv -in @('production','prod','prd','live')) { $fileEnv = '' }

# Read the same way backup-windows.ps1 reads it, and for the reasons set out at
# length there: double quotes, a commented-out example, and stray whitespace are
# all things a person typing this line does, and the two scripts disagreeing
# about what the file says is the one failure this whole mechanism exists to
# prevent.
$targetEnv = ''
$cfgLine = Select-String -LiteralPath "$root\local-config.ps1" -Pattern '^\s*\$env:LGERP_ENVIRONMENT\s*=' -ErrorAction SilentlyContinue |
           Select-Object -First 1
if ($cfgLine) {
  $m = [regex]::Match($cfgLine.Line, '=\s*[''"]([^''"]*)[''"]')
  if ($m.Success) { $targetEnv = $m.Groups[1].Value.Trim().ToLower() }
}
$targetIsProduction = (-not $targetEnv) -or ($targetEnv -in @('production','prod','prd','live'))

if ((-not $Into) -and $fileEnv -and $targetIsProduction) {
  Write-Host "`n  ================================================================" -ForegroundColor Red
  Write-Host "   REFUSED - THAT BACKUP IS FROM THE $($fileEnv.ToUpper()) ENVIRONMENT." -ForegroundColor Red
  Write-Host "  ================================================================" -ForegroundColor Red
  Write-Host "   You are pointed at PRODUCTION - the council's live database."    -ForegroundColor Red
  Write-Host "   Restoring a $fileEnv backup over it would replace the live"      -ForegroundColor Red
  Write-Host "   register with a copy: every payment, service request, rate"      -ForegroundColor Red
  Write-Host "   adjustment and document filed since that copy was taken would"   -ForegroundColor Red
  Write-Host "   be gone, with no undo and nothing to say so."                    -ForegroundColor Red
  Write-Host ""
  Write-Host "   Nothing has been changed."                                       -ForegroundColor Red
  Write-Host ""
  Write-Host "   If you meant to REFRESH THE TEST ENVIRONMENT from production,"   -ForegroundColor Yellow
  Write-Host "   close this and run Refresh-Test.bat instead - it does the whole"  -ForegroundColor Yellow
  Write-Host "   job in the right direction and will not let it run backwards."   -ForegroundColor Yellow
  Write-Host ""
  Write-Host "   If you only want to LOOK INSIDE this backup, restore it into a"  -ForegroundColor Yellow
  Write-Host "   scratch database:  Restore.bat -File `"$File`" -Into lgerp_scratch" -ForegroundColor Yellow
  Write-Host "  ================================================================`n" -ForegroundColor Red
  exit 1
}

if (-not $Into) {
  Write-Host "`n  ------------------------------------------------------------" -ForegroundColor Yellow
  Write-Host "   THIS REPLACES THE LIVE DATABASE." -ForegroundColor Yellow
  Write-Host "   Everything recorded since $((Get-Item -LiteralPath $File).LastWriteTime.ToString('yyyy-MM-dd HH:mm')) will be lost:"  -ForegroundColor Yellow
  Write-Host "   requests lodged, bookings made, payments receipted." -ForegroundColor Yellow
  Write-Host "   Stop the LGERP server first, or the restore will fail." -ForegroundColor Yellow
  Write-Host "   To test a backup safely instead, use:  -Into lgerp_restore_test" -ForegroundColor Yellow
  Write-Host "  ------------------------------------------------------------`n" -ForegroundColor Yellow
  $c1 = Read-Host "  Type the database name to confirm ($targetDb)"
  if ($c1 -ne $targetDb) { Write-Host "`n  That did not match. Nothing has been changed.`n"; exit 0 }
  $c2 = Read-Host "  Last chance. Type RESTORE to go ahead"
  if ($c2 -ne 'RESTORE') { Write-Host "`n  Cancelled. Nothing has been changed.`n"; exit 0 }
} else {
  # Create the scratch database if it does not exist yet. Connect to the server's
  # default database to do it, since you cannot create a database from inside it.
  #
  # THE SUBEXPRESSION AROUND $b.Uri.AbsoluteUri IS LOAD-BEARING, and this was
  # wrong for as long as the switch has existed. An unquoted argument to a native
  # command that starts with literal text is parsed as an expandable string, so
  # `--dbname=$b.Uri.AbsoluteUri` substituted $b and left `.Uri.AbsoluteUri`
  # as text. psql was handed `--dbname=postgres://.../postgres.Uri.AbsoluteUri`,
  # failed, and said nothing: stderr went to $null, the output went to Out-Null,
  # and the exit code was never read. pg_restore then aimed at a database that
  # did not exist, and the operator was told "the restore did NOT work - only 0
  # tables are present" - a verdict on their BACKUP. -Into is the documented way
  # to prove a backup is good before you need it, and it could never work.
  #
  # Existence is asked FIRST rather than creating and reading the error text
  # back, because capturing a native command's stderr (2>&1) while
  # $ErrorActionPreference is 'Stop' turns any stderr line into a terminating
  # error in Windows PowerShell 5.1 - which is the version every .bat here
  # launches. Asking, then creating, needs neither.
  $b = [System.UriBuilder]$env:DATABASE_URL; $b.Path = '/postgres'
  $adminUrl = $b.Uri.AbsoluteUri
  $already = & $psql --dbname="$adminUrl" -t -A -c "SELECT 1 FROM pg_database WHERE datname = '$Into'"
  if (("$already").Trim() -ne '1') {
    & $psql --dbname="$adminUrl" -v ON_ERROR_STOP=1 -c "CREATE DATABASE `"$Into`""
    if ($LASTEXITCODE -ne 0) {
      Write-Host "`n  Could not create the scratch database '$Into'. Read the message above." -ForegroundColor Red
      Write-Host "  Nothing has been restored and your live database has not been touched."   -ForegroundColor Red
      Write-Host "  The usual causes are the database user not being allowed to create"       -ForegroundColor Red
      Write-Host "  databases, or PostgreSQL not running.`n"                                  -ForegroundColor Red
      exit 1
    }
  }
}

Write-Host "`n  Restoring. This can take several minutes. Please wait...`n"
# --clean --if-exists drops what is there first, so a restore over an existing
# database is a replacement rather than a merge. Ownership and privileges are
# skipped: the roles on a restored machine are rarely the ones on the original.
# An encrypted dump (Backup.bat -Encrypt) is opened to a temporary file first,
# with the keyring on this machine, and the temporary file is removed after.
$restoreFrom = $File
$plainTemp = $null
& node (Join-Path $PSScriptRoot 'db\backup-crypt.js') is-encrypted "$File"
if ($LASTEXITCODE -eq 0) {
  $plainTemp = Join-Path $env:TEMP ("lgerp-restore-" + [guid]::NewGuid().ToString('N') + ".dump")
  Write-Host "  This backup is encrypted. Opening it with the keyring on this machine..."
  & node (Join-Path $PSScriptRoot 'db\backup-crypt.js') decrypt "$File" "$plainTemp"
  if ($LASTEXITCODE -ne 0) {
    Write-Host "`n  The backup could not be opened. Nothing has been changed.`n" -ForegroundColor Red
    exit 1
  }
  $restoreFrom = $plainTemp
}
& $pgRestore --dbname="$targetUrl" --clean --if-exists --no-owner --no-privileges "$restoreFrom"
$code = $LASTEXITCODE
if ($plainTemp) { Remove-Item -Force -LiteralPath $plainTemp -ErrorAction SilentlyContinue }

# pg_restore exits non-zero for warnings as well as failures (dropping an object
# that was never there, most often). Rather than guess, check that the restored
# database actually has the tables in it.
$check = & $psql --dbname="$targetUrl" -t -A -c "SELECT count(*) FROM information_schema.tables WHERE table_schema IN ('property','platform','meta')" 2>$null
$tables = 0; [int]::TryParse(("$check").Trim(), [ref]$tables) | Out-Null

if ($tables -lt 50) {
  Write-Host "`n  The restore did NOT work - only $tables tables are present." -ForegroundColor Red
  Write-Host "  Read the messages above. The database is not usable in this state.`n"
  exit 1
}

if ($code -ne 0) {
  Write-Host "`n  pg_restore reported warnings, but the database looks complete" -ForegroundColor Yellow
  Write-Host "  ($tables tables). Warnings about dropping objects that did not exist are normal.`n" -ForegroundColor Yellow
} else {
  Write-Host "`n  Restored - $tables tables." -ForegroundColor Green
}

# =============================================================================
# THE OTHER HALF OF THE RESTORE.
#
# Asked of the RESTORED database, because that is the only thing that knows what
# this backup expected to find. If it says every attachment is in the database
# (which is true for almost every council) this whole section prints one green
# line and we are done, exactly as before.
# =============================================================================
$extFiles = $null
$extKinds = ''
$attSql = @'
SELECT (SELECT count(*) FROM property.sr_attachment    WHERE storage <> 'database' AND storage_key IS NOT NULL)
     + (SELECT count(*) FROM property.attachment       WHERE storage <> 'database' AND storage_path IS NOT NULL)
     + (SELECT count(*) FROM property.hr_document      WHERE storage <> 'database' AND storage_key IS NOT NULL)
     + (SELECT count(*) FROM property.waste_attachment WHERE storage <> 'database' AND storage_key IS NOT NULL)
     + (SELECT count(*) FROM property.kb_attachment    WHERE storage <> 'database' AND storage_key IS NOT NULL)
     + (SELECT count(*) FROM property.venue_booking    WHERE insurance_storage <> 'database' AND insurance_storage_key IS NOT NULL);
'@
$attOut = & $psql --dbname="$targetUrl" -t -A -v ON_ERROR_STOP=1 -c $attSql 2>&1
if ($LASTEXITCODE -eq 0) {
  $n = 0
  if ([int]::TryParse(("$attOut").Trim(), [ref]$n)) { $extFiles = $n }
} elseif ("$attOut" -match 'does not exist') {
  # A dump taken before migration 0212 cannot have external attachments: the
  # columns that would record them did not exist when it was written.
  $extFiles = 0
}

$attachmentsOutstanding = $false

if ($extFiles -eq 0) {
  Write-Host "  Every attachment is inside this dump - nothing else to restore." -ForegroundColor Green
}
elseif ($extFiles -gt 0) {
  Write-Host ""
  Write-Host "  ============================================================" -ForegroundColor Yellow
  Write-Host "   THE DATABASE IS BACK. THE FILES MAY NOT BE."                 -ForegroundColor Yellow
  Write-Host "   This database expects $extFiles attachment file(s) that live" -ForegroundColor Yellow
  Write-Host "   OUTSIDE it - photographs, certificates, HR and scanned"      -ForegroundColor Yellow
  Write-Host "   documents. They were never in this dump."                     -ForegroundColor Yellow
  Write-Host "  ============================================================" -ForegroundColor Yellow

  $attSrc = Join-Path (Split-Path -Parent $File) 'attachments'
  $haveCopy = Test-Path -LiteralPath $attSrc

  if ($Into) {
    # A test restore must never touch the store. The scratch database and the
    # live one are sharing it, and "tidying up" against the scratch one would
    # delete production files.
    $attachmentsOutstanding = $true
    Write-Host "`n   This is a TEST restore (-Into $targetDb), so nothing was done to the" -ForegroundColor Yellow
    Write-Host "   attachment store - and nothing should be." -ForegroundColor Yellow
    Write-Host "   $targetDb and your live database are sharing the same files." -ForegroundColor Yellow
    Write-Host "   Do NOT run a consistency check, a clean-up or a relocation against" -ForegroundColor Yellow
    # ${targetDb}, not $targetDb, and the braces are load-bearing. A colon after
    # a variable name starts a scope or drive qualifier ($env:PATH, $global:x),
    # so "$targetDb:" is a PARSE error rather than a runtime one: the whole
    # script fails to load and Restore.bat does nothing at all. That is the
    # worst place in the product for it, because a council only opens this file
    # on the day they have already lost something.
    Write-Host "   ${targetDb}: it does not reference anything uploaded since this backup," -ForegroundColor Yellow
    Write-Host "   so the LIVE council's photographs would look like orphans." -ForegroundColor Yellow
  }
  elseif ($SkipAttachments) {
    $attachmentsOutstanding = $true
    Write-Host "`n   -SkipAttachments was given, so the files were left alone." -ForegroundColor Yellow
  }
  elseif (-not $haveCopy) {
    $attachmentsOutstanding = $true
    Write-Host "`n   There is no 'attachments' folder beside this dump, so this script" -ForegroundColor Red
    Write-Host "   cannot put them back."                                               -ForegroundColor Red
    Write-Host "   Restore the attachment store from ITS OWN backup, to the same point" -ForegroundColor Red
    Write-Host "   in time as this dump. If it is object storage, that is a bucket"     -ForegroundColor Red
    Write-Host "   restore or a version rollback."                                      -ForegroundColor Red
  }
  else {
    # NO LINUX FALLBACK PATH. This used to default to /var/lib/lgerp/attachments,
    # which on Windows resolves to C:\var\lib\... - so an unset ATTACHMENT_DIR
    # would have had this script CREATE that folder and mirror the council's
    # documents into it, where nothing would ever read them. Refusing is the only
    # safe answer: there is no way to guess where the files belong, and the
    # likeliest reason the setting is gone is a re-run of Setup, which rewrites
    # local-config.ps1 wholesale.
    $dst = "$env:ATTACHMENT_DIR"
    if (-not $dst) {
      $attachmentsOutstanding = $true
      Write-Host "`n   A copy of the attachment files was found beside the dump:"  -ForegroundColor Red
      Write-Host "     $attSrc"                                                    -ForegroundColor Red
      Write-Host "   but ATTACHMENT_DIR is not set, so there is nowhere to put"    -ForegroundColor Red
      Write-Host "   them back to and this script will not guess."                 -ForegroundColor Red
      Write-Host ""
      Write-Host "   Set ATTACHMENT_DIR in local-config.ps1 to the folder this"    -ForegroundColor Yellow
      Write-Host "   council keeps attachments in, and run this again. If it used" -ForegroundColor Yellow
      Write-Host "   to be set, re-running Setup.bat rewrites that file and would" -ForegroundColor Yellow
      Write-Host "   have removed the line. RUNBOOK section 7.3."                  -ForegroundColor Yellow
    }
    else {
      Write-Host "`n   A copy of the attachment files was found beside the dump:"
      Write-Host "     $attSrc"
      Write-Host "   It would be restored to:"
      Write-Host "     $dst"
      Write-Host "   THIS REPLACES the contents of that folder." -ForegroundColor Yellow
      $go = $RestoreAttachments
      if (-not $go) {
        $ans = Read-Host "`n   Restore the attachment files too? (type YES)"
        $go = ($ans -eq 'YES')
      }
      if (-not $go) {
        $attachmentsOutstanding = $true
        Write-Host "`n   Left alone. The database is restored and the files are not." -ForegroundColor Yellow
      } else {
        if (-not (Test-Path -LiteralPath $dst)) { New-Item -ItemType Directory -Path $dst -Force | Out-Null }
        & robocopy $attSrc $dst /MIR /R:2 /W:5 /NFL /NDL /NJH /NJS /NP | Out-Null
        $rc = $LASTEXITCODE
        if ($rc -ge 8) {
          $attachmentsOutstanding = $true
          Write-Host "`n   The attachment restore FAILED (robocopy exit code $rc)." -ForegroundColor Red
        } else {
          $put = (Get-ChildItem -LiteralPath $dst -Recurse -File -ErrorAction SilentlyContinue | Measure-Object).Count
          Write-Host "`n   Restored $put attachment file(s) to $dst" -ForegroundColor Green
          Write-Host "   Check them from Administration - Attachment storage: it will list" -ForegroundColor Green
          Write-Host "   any row whose file is still missing." -ForegroundColor Green
        }
      }
    }
  }
}
else {
  Write-Host "  (Could not ask the restored database where its attachments are." -ForegroundColor DarkYellow
  Write-Host "   If you have set ATTACHMENT_STORAGE, check them before going live.)" -ForegroundColor DarkYellow
}

Write-Host "  ------------------------------------------------------------"
if ($Into) {
  Write-Host "   Restored into $targetDb, NOT the live database."
  Write-Host "   Your live data was not touched."
} else {
  Write-Host "   Start the system again with Start.bat, then sign in and check"
  Write-Host "   that the most recent records you expect are actually there."
  if ($extFiles -gt 0) {
    Write-Host "   Then run the attachment consistency check (Administration -"
    Write-Host "   Attachment storage) before you tell anyone the restore is done."
  }
}
Write-Host "  ------------------------------------------------------------`n"

# The restore of the DATABASE succeeded. Saying so and stopping, while the
# council's photographs and documents are still missing, is the failure this
# whole section exists to prevent - so the exit code says "not finished".
if ($attachmentsOutstanding) {
  Write-Host "  NOT FINISHED: the database is restored and $extFiles attachment file(s) are not." -ForegroundColor Red
  Write-Host "  RUNBOOK section 7.3.`n" -ForegroundColor Red
  exit 2
}
