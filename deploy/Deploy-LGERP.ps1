<#
.SYNOPSIS
  Deploys the LGERP build in this repository to the LIVE server.

.DESCRIPTION
  Works out what has changed since the last deployment (staff web build, resident
  app build, API source, database migrations), sends only those parts to the server
  and runs the release there: backup, migrations, API image rebuild and restart,
  then the web apps. The server checks its own work and puts the previous API back
  if the new one fails.

  Run it from a PowerShell or Command Prompt window, after the build is done:
      deploy-live.bat -Check        shows what would be deployed, changes nothing
      deploy-live.bat               deploys (asks you to confirm)
      deploy-live.bat -Rollback     undoes the last release (database changes stay)
      deploy-test.bat               the same, but to the TEST copy on the server
                                    (see README.txt, "Test environment on the server")

  One-time setup:  PuTTY installed (pscp.exe and plink.exe), a saved PuTTY session
  that logs in as btcadmin, and ideally Pageant holding your key so you are not
  asked for the passphrase three times.

.PARAMETER Check     Report only. Nothing is sent or changed.
.PARAMETER Yes       Do not ask for confirmation.
.PARAMETER All       Send every component even if it looks unchanged.
.PARAMETER Force     Skip the local safety checks (stale build, service worker). Use rarely.
.PARAMETER Rollback  Undo the last release on the server.
.PARAMETER Test      Deploy to the TEST copy on the server (/opt/lgerp-test) instead of live.
.PARAMETER Batch     Pass -batch to PuTTY tools (use only when Pageant holds the key).
.PARAMETER Note      A short note recorded in the server's release history.
.PARAMETER Session   Name of the saved PuTTY session.
.PARAMETER Target    user@host used with that session.
.PARAMETER Root      The repository folder. Default: the folder above this script.
.PARAMETER TimeoutSeconds  How long to wait for the server's status answer (default 90).
#>
[CmdletBinding()]
param(
    [switch]$Check,
    [switch]$Yes,
    [switch]$All,
    [switch]$Force,
    [switch]$Rollback,
    [switch]$Batch,
    [switch]$Test,
    [string]$Note = '',
    [string]$Session = 'lgerp.bigtechnology.com.au',
    [string]$Target = 'btcadmin@lgerp.bigtechnology.com.au',
    [string]$Root = '',
    [int]$TimeoutSeconds = 90
)

$ErrorActionPreference = 'Stop'
$ServerScript = '/opt/lgerp/ops/release.sh'
$Where = 'LIVE'
$BatName = 'deploy-live.bat'
if ($Test) {
    # The test copy has its own folder, database and web addresses. Its release.sh is a
    # small wrapper that points the standard release script at /opt/lgerp-test.
    $ServerScript = '/opt/lgerp-test/ops/release.sh'
    $Where = 'TEST'
    $BatName = 'deploy-test.bat'
    Write-Host 'Deploying to the TEST environment (/opt/lgerp-test). Live is not touched.' -ForegroundColor Cyan
}

function Fail([string]$m) { Write-Host ''; Write-Host "STOPPED: $m" -ForegroundColor Red; exit 1 }
function Info([string]$m) { Write-Host $m }
function Warn([string]$m) { Write-Host "WARNING: $m" -ForegroundColor Yellow }

function Find-Tool([string]$name) {
    $c = Get-Command $name -ErrorAction SilentlyContinue
    if ($c) { return $c.Source }
    foreach ($d in @("$env:ProgramFiles\PuTTY", "${env:ProgramFiles(x86)}\PuTTY")) {
        $p = Join-Path $d $name
        if (Test-Path -LiteralPath $p) { return $p }
    }
    Fail "$name was not found. Install PuTTY (it includes pscp.exe and plink.exe)."
}

$plink = Find-Tool 'plink.exe'
$pscp  = Find-Tool 'pscp.exe'
$tar   = Find-Tool 'tar.exe'

if ($Root -eq '') { $Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path }
$Root = $Root.TrimEnd('\')

# A saved PuTTY session that already contains a host name makes plink treat the first
# plain argument as the COMMAND, not the host. So read the session and only name the
# host when the session has none.
$SessionHost = ''
try {
    $regPath = 'HKCU:\Software\SimonTatham\PuTTY\Sessions\' + [uri]::EscapeDataString($Session)
    $SessionHost = [string](Get-ItemProperty -Path $regPath -ErrorAction Stop).HostName
} catch { $SessionHost = '' }
$User = 'btcadmin'
if ($Target -match '^([^@]+)@') { $User = $Matches[1] }

function Quote-Arg([string]$a) { return '"' + ($a -replace '"', '\"') + '"' }

function Remote([string]$cmd, [switch]$Capture) {
    $a = @('-load', $Session)
    if ($Batch) { $a += '-batch' }
    if ($SessionHost -ne '') { $a += '-l'; $a += $User } else { $a += $Target }
    $a += $cmd
    if ($Capture) {
        # Only the output is captured. Prompts (for example the key passphrase) stay on
        # the screen, and the call gives up after $TimeoutSeconds instead of hanging.
        $psi = New-Object System.Diagnostics.ProcessStartInfo
        $psi.FileName = $plink
        $psi.Arguments = (($a | ForEach-Object { Quote-Arg $_ }) -join ' ')
        $psi.UseShellExecute = $false
        $psi.RedirectStandardOutput = $true
        $proc = [System.Diagnostics.Process]::Start($psi)
        $reader = $proc.StandardOutput.ReadToEndAsync()
        if (-not $proc.WaitForExit($TimeoutSeconds * 1000)) {
            try { $proc.Kill() } catch { }
            $script:RemoteCode = -1
            return @()
        }
        $script:RemoteCode = $proc.ExitCode
        return ($reader.Result -split "`r?`n")
    }
    & $plink @a | Out-Host
    return $LASTEXITCODE
}

# ---- rollback ---------------------------------------------------------------
if ($Rollback) {
    Info "This undoes the last release on the $Where server (API image and/or web builds)."
    Info 'Database changes are not undone; they only added tables and columns.'
    if (-not $Yes) {
        $r = Read-Host 'Type yes to roll back'
        if ($r -ne 'yes') { Fail 'Cancelled.' }
    }
    $code = Remote "sudo $ServerScript --rollback"
    if ($code -ne 0) { Fail "The rollback reported a problem (exit $code). Read the output above." }
    exit 0
}

# ---- the folders we need ----------------------------------------------------
foreach ($p in @('apps\web', 'apps\api', 'db\migrations')) {
    if (-not (Test-Path -LiteralPath (Join-Path $Root $p))) {
        Fail "'$p' was not found under $Root. Run this from the LGERP repository (its deploy folder), or pass -Root."
    }
}

function Get-RelFiles([string]$dir, [string[]]$excludeTop) {
    $base = (Resolve-Path -LiteralPath $dir).Path.TrimEnd('\')
    $map = @{}
    foreach ($f in (Get-ChildItem -LiteralPath $base -Recurse -File -Force)) {
        $rel = $f.FullName.Substring($base.Length + 1).Replace('\', '/')
        $skip = $false
        foreach ($x in $excludeTop) { if ($rel -eq $x -or $rel.StartsWith($x + '/')) { $skip = $true } }
        if (-not $skip) { $map[$rel] = $f }
    }
    return $map
}

function Get-TreeHash([string]$dir, [string[]]$excludeTop = @()) {
    $map = Get-RelFiles $dir $excludeTop
    $keys = [string[]]$map.Keys
    [Array]::Sort($keys, [StringComparer]::Ordinal)
    $sb = New-Object System.Text.StringBuilder
    foreach ($k in $keys) {
        $h = (Get-FileHash -LiteralPath $map[$k].FullName -Algorithm SHA256).Hash
        [void]$sb.Append($k + '|' + $h + "`n")
    }
    $sha = [System.Security.Cryptography.SHA256]::Create()
    $bytes = $sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($sb.ToString()))
    return ([BitConverter]::ToString($bytes) -replace '-', '').ToLower()
}

function Get-Newest([string]$dir, [string[]]$excludeTop = @()) {
    $map = Get-RelFiles $dir $excludeTop
    $newest = [DateTime]::MinValue
    foreach ($f in $map.Values) { if ($f.LastWriteTime -gt $newest) { $newest = $f.LastWriteTime } }
    return $newest
}

# ---- what do we have locally ------------------------------------------------
$webDist = Join-Path $Root 'apps\web\dist'
$mobDist = Join-Path $Root 'apps\mobile\dist'
$apiDir  = Join-Path $Root 'apps\api'
$migDir  = Join-Path $Root 'db\migrations'

$have = [ordered]@{
    web        = (Test-Path -LiteralPath $webDist)
    mobile     = (Test-Path -LiteralPath $mobDist)
    api        = $true
    migrations = $true
}

Info "Repository : $Root"
Info 'Reading the build (this takes a few seconds)...'
$hash = [ordered]@{}
# Build 46 (Changes for Claude version 11): the small Node server that serves each web app
# (serve.cjs and the two files it loads) travels with its build. Before this only dist was
# sent, so the server kept serving every new build through the serve.cjs it was first
# installed with, whose security policy refused Google Maps and whose referrer setting
# OpenStreetMap blocks. The files are part of the component's fingerprint, so a change to
# them alone is deployed too.
$serveFiles = @('serve.cjs', 'brand-source.cjs', 'port-guard.cjs')
function Get-ServeHash([string]$appDir) {
    $sb = New-Object System.Text.StringBuilder
    foreach ($f in $serveFiles) {
        $p = Join-Path $appDir $f
        if (Test-Path -LiteralPath $p) { [void]$sb.Append($f + '|' + (Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash + "`n") }
    }
    return $sb.ToString()
}
function Join-Hash([string]$a, [string]$b) {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    return ([BitConverter]::ToString($sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($a + "`n" + $b))) -replace '-', '').ToLower()
}
if ($have.web)    { $hash.web    = Join-Hash (Get-TreeHash $webDist) (Get-ServeHash (Join-Path $Root 'apps\web')) }
if ($have.mobile) { $hash.mobile = Join-Hash (Get-TreeHash $mobDist) (Get-ServeHash (Join-Path $Root 'apps\mobile')) }
$hash.api        = Get-TreeHash $apiDir @('node_modules', 'dist', 'coverage')
$hash.migrations = Get-TreeHash $migDir

$localMig = @(Get-ChildItem -LiteralPath $migDir -Filter '*.sql' | Sort-Object Name | ForEach-Object { $_.Name })
if ($localMig.Count -eq 0) { Fail 'There are no migration files in db\migrations.' }
$localNewest = $localMig[$localMig.Count - 1]

# ---- what does the server have ----------------------------------------------
function Get-ServerStatus {
$out = Remote ("mkdir -p ~/incoming && sudo $ServerScript --status") -Capture
$txt = ($out -join "`n")
if ($txt -notmatch 'LGERP-STATE-BEGIN') {
    if ($script:RemoteCode -eq -1) {
        Fail ("The server did not answer within $TimeoutSeconds seconds. Either the server's firewall is dropping this PC (SSH is allowed only from the addresses in admin_cidrs, so check this PC's public address with: Invoke-RestMethod https://api.ipify.org), " +
              "or the key passphrase prompt was left waiting. Test by hand: plink -load `"$Session`" $Target `"echo connected`". Nothing was sent.")
    }
    if ($script:RemoteCode -ne 0 -and $txt.Trim() -eq '') {
        Fail ("Could not run a command on the server (plink exit code $($script:RemoteCode)). " +
              "'Connection timed out' means the server's firewall is not accepting connections from this PC's address. " +
              "Other causes: a wrong PuTTY session name (-Session), a wrong key or passphrase, or no network. Nothing was sent.")
    }
}
if ($txt -notmatch '(?s)LGERP-STATE-BEGIN\s*(\{.*?\})\s*LGERP-STATE-END') {
    Fail ("The server answered, but not with a release status. Is $ServerScript installed (sudo install -m 700 -o root -g root release.sh $ServerScript)? Output was:`n$txt")
}
return ($Matches[1] | ConvertFrom-Json)
}
Info 'Asking the server what is deployed (you may be asked for your key passphrase)...'
$server = Get-ServerStatus

# Build 61 (Changes for Claude v21): THE TEST COPY'S RELEASE SCRIPT.
# Build 58's deploy put the full release.sh over the test copy's small wrapper, which had
# told it to work on /opt/lgerp-test. Without the wrapper the script worked on LIVE: the
# test deploy compared this build with what LIVE had, said "already has this build", and a
# deploy with -All released to live, not to test. From build 61 the script knows the copy
# it sits in, and a test deploy first puts it right: the wrapper's settings are kept in
# /opt/lgerp-test/ops/release.env, the new release.sh is installed, and the server is asked
# again. A test deploy then goes ahead only when the server says it is working on the test copy.
$scriptVer = 0
if ($server.PSObject.Properties['release_script']) { $scriptVer = [int]$server.release_script }
# Build 63: also when it is older than 63, which backs up a test copy that has no backup script of its own.
# Build 64: and older than 64, which asks a test copy's API the way it actually listens and keeps the test copy's backups in its own folder.
# Build 65: and older than 65, which checks a test copy inside its container when its ready address does not answer from the server.
# Build 66: and older than 66, which lets a test copy read live's backups (read-only) for Refresh Test from Live.
if ($scriptVer -lt 66) {
    $newReleaseScript = Join-Path $PSScriptRoot 'release.sh'
    if (-not (Test-Path -LiteralPath $newReleaseScript)) { Fail "deploy\release.sh is missing from this folder. Nothing was sent." }
    Info "The server's release.sh is older than build 66. Updating it..."
    $pa0 = @('-load', $Session)
    if ($Batch) { $pa0 += '-batch' }
    $pa0 += $newReleaseScript
    $pa0 += ($Target + ':incoming/release.sh')
    & $pscp @pa0
    $c0 = 1
    if ($LASTEXITCODE -eq 0) {
        $serverOpsDir = $ServerScript.Substring(0, $ServerScript.LastIndexOf('/'))
        # Keep a wrapper's settings (its export lines) before the wrapper is replaced, and never overwrite a release.env already there.
        $keep = "if sudo -n grep -q '^exec /opt/lgerp/ops/release.sh' $ServerScript 2>/dev/null && ! sudo -n test -e $serverOpsDir/release.env; then sudo -n grep '^export LGERP_' $ServerScript | sudo -n tee $serverOpsDir/release.env >/dev/null && sudo -n chmod 600 $serverOpsDir/release.env; fi; "
        $c0 = Remote ($keep + "sudo -n install -m 700 -o root -g root `$HOME/incoming/release.sh $ServerScript")
    }
    if ($c0 -ne 0) {
        if ($Test) {
            Fail ("Could not update the test copy's release.sh, so this PC cannot be sure the server is working on the test copy and not on live. Nothing was sent. " +
                  "On the server run once: if grep -q '^exec /opt/lgerp/ops/release.sh' $ServerScript; then grep '^export LGERP_' $ServerScript | sudo tee /opt/lgerp-test/ops/release.env; fi; sudo install -m 700 -o root -g root ~/incoming/release.sh $ServerScript   then run $BatName again.")
        }
        Warn ("Could not update the server's release.sh. On the server run once: sudo install -m 700 -o root -g root ~/incoming/release.sh $ServerScript, then: sudo $ServerScript --backup-folder")
    } else {
        Info "The server's release.sh is now build 66. Asking the server again..."
        $server = Get-ServerStatus
    }
}
if ($Test) {
    # Its own name on purpose: PowerShell names ignore case, so a name like the -Root parameter would overwrite this PC's repository folder.
    $serverCopyRoot = ''
    if ($server.PSObject.Properties['root']) { $serverCopyRoot = [string]$server.root }
    if ($serverCopyRoot -eq '' -or $serverCopyRoot -eq '/opt/lgerp' -or ($server.PSObject.Properties['copy'] -and [string]$server.copy -eq 'live')) {
        Fail ("The server's test release script is working on LIVE ($(if ($serverCopyRoot) { $serverCopyRoot } else { 'unknown' })), not on the test copy. Nothing was sent. " +
              "Put the test copy's settings in /opt/lgerp-test/ops/release.env (see deploy\release-test.env) and install this build's release.sh at $ServerScript, then run $BatName again.")
    }
    Info ("Test copy on the server: $serverCopyRoot (API image $($server.image)).")
}
$st = $server.state
# Build 46: a server whose release.sh is older than build 46 swaps only the dist folders, so
# the web server files sent with the build would be ignored. Say so before anything is sent.
if (-not $server.PSObject.Properties['release_script'] -or [int]$server.release_script -lt 46) {
    Warn ("The server's release.sh is older than build 46, so it will not update the web servers (serve.cjs) that carry the Google Maps and OpenStreetMap settings. " +
          "Install this build's deploy\release.sh on the server once (sudo install -m 700 -o root -g root release.sh $ServerScript), then deploy again.")
}

if ([string]::CompareOrdinal($localNewest, [string]$server.migrations_newest) -lt 0) {
    if (-not $Force) {
        Fail "This folder's newest migration is $localNewest but the server already has $($server.migrations_newest). This looks like an older or incomplete copy of the code. Nothing was sent."
    }
}

# ---- decide -----------------------------------------------------------------
$plan = [ordered]@{}
foreach ($name in @('web', 'mobile', 'api', 'migrations')) {
    if ($name -eq 'web' -and -not $have.web) { continue }
    if ($name -eq 'mobile' -and -not $have.mobile) { continue }
    $serverHash = ''
    if ($st -and $st.PSObject.Properties[$name]) { $serverHash = [string]$st.$name }
    $plan[$name] = ($All -or ($serverHash -ne $hash[$name]))
}

$label = @{ web = 'Staff web app'; mobile = 'Resident web app'; api = 'API (rebuild + restart)'; migrations = 'Database migrations' }
Write-Host ''
Write-Host 'What will be deployed' -ForegroundColor Cyan
$any = $false
foreach ($k in $plan.Keys) {
    $state = 'unchanged, skipped'
    if ($plan[$k]) { $state = 'CHANGED, will be sent'; $any = $true }
    Write-Host ('  {0,-26} {1}' -f $label[$k], $state)
}
Write-Host ('  Newest migration here: {0}   on server: {1}' -f $localNewest, $server.migrations_newest)
if ($st -and $st.last) { Write-Host ('  Last release on the server: {0}  ({1})' -f $st.last.stamp, (($st.last.components) -join ', ')) }

if (-not $any) {
    Write-Host ''
    Write-Host 'The server already has this build. Nothing to deploy. (Use -All to send it again.)' -ForegroundColor Green
    exit 0
}

# ---- local safety checks ----------------------------------------------------
$problems = @()
if ($plan.Contains('web') -and $plan.web) {
    $sw = Join-Path $webDist 'sw.js'
    if (Test-Path -LiteralPath $sw) {
        if (-not (Select-String -LiteralPath $sw -SimpleMatch '/environment' -Quiet)) {
            $problems += 'The staff build''s sw.js does not exclude /environment from its cache. The sign-in page would show "Environment unknown" on repeat visits. Fix neverCache() in the source and rebuild.'
        }
    }
    $webSrc = Join-Path $Root 'apps\web\src'
    if (Test-Path -LiteralPath $webSrc) {
        if ((Get-Newest $webSrc) -gt (Get-Newest $webDist)) {
            $problems += 'apps\web\src has files newer than apps\web\dist. The staff build may be out of date: run the build again.'
        }
    }
}
if ($plan.Contains('mobile') -and $plan.mobile) {
    $mobSrc = Join-Path $Root 'apps\mobile\src'
    if (Test-Path -LiteralPath $mobSrc) {
        if ((Get-Newest $mobSrc) -gt (Get-Newest $mobDist)) {
            $problems += 'apps\mobile\src has files newer than apps\mobile\dist. The resident build may be out of date: run the build again.'
        }
    }
}
foreach ($p in $problems) { Warn $p }
if ($problems.Count -gt 0 -and -not $Force) {
    Fail 'Fix the warnings above, or run again with -Force if you are sure. Nothing was sent.'
}

if ($Check) {
    Write-Host ''
    Write-Host 'Check only: nothing was sent or changed.' -ForegroundColor Green
    exit 0
}

if (-not $Yes) {
    Write-Host ''
    $r = Read-Host "Deploy these to the $Where server now? Type yes"
    if ($r -ne 'yes') { Fail 'Cancelled. Nothing was sent.' }
}

# ---- make the bundle --------------------------------------------------------
$stamp  = Get-Date -Format 'yyyyMMdd-HHmmss'
$tmp    = Join-Path $env:TEMP "lgerp-release-$stamp"
New-Item -ItemType Directory -Path $tmp | Out-Null
$bundleName = $(if ($Test) { "lgerp-test-release-$stamp.tgz" } else { "lgerp-release-$stamp.tgz" })
$bundle = Join-Path $tmp $bundleName

$manifest = [ordered]@{ stamp = $stamp; note = $Note; by = $env:USERNAME }
$members = @()
if ($plan.Contains('web') -and $plan.web) {
    $manifest.web = $hash.web; $members += 'apps/web/dist'
    foreach ($f in $serveFiles) { if (Test-Path -LiteralPath (Join-Path $Root "apps\web\$f")) { $members += "apps/web/$f" } }
}
if ($plan.Contains('mobile') -and $plan.mobile) {
    $manifest.mobile = $hash.mobile; $members += 'apps/mobile/dist'
    foreach ($f in $serveFiles) { if (Test-Path -LiteralPath (Join-Path $Root "apps\mobile\$f")) { $members += "apps/mobile/$f" } }
}
if ($plan.api)                                  { $manifest.api = $hash.api;       $members += 'apps/api' }
if ($plan.migrations)                           { $manifest.migrations = $hash.migrations; $members += 'db/migrations' }

$json = $manifest | ConvertTo-Json
[System.IO.File]::WriteAllText((Join-Path $tmp 'manifest.json'), $json, (New-Object System.Text.UTF8Encoding $false))

$targs = @('-czf', $bundle,
           '--exclude=apps/api/node_modules', '--exclude=apps/api/dist', '--exclude=apps/api/coverage',
           '-C', $Root) + $members + @('-C', $tmp, 'manifest.json')
& $tar @targs
if ($LASTEXITCODE -ne 0) { Fail 'Could not create the bundle with tar.exe.' }
$size = [math]::Round((Get-Item -LiteralPath $bundle).Length / 1MB, 1)
$sha = (Get-FileHash -LiteralPath $bundle -Algorithm SHA256).Hash.ToLower()
Info ("Bundle ready: {0} MB" -f $size)

# ---- send and run -----------------------------------------------------------
Info 'Sending to the server...'
$pa = @('-load', $Session)
if ($Batch) { $pa += '-batch' }
$pa += $bundle
$pa += ($Target + ':incoming/' + $bundleName)
& $pscp @pa
if ($LASTEXITCODE -ne 0) { Fail 'The upload failed. Nothing was changed on the server.' }

Write-Host ''
Write-Host '---- Server output ----' -ForegroundColor Cyan
$remoteCmd = 'sudo ' + $ServerScript + ' $HOME/incoming/' + $bundleName + ' ' + $sha
$code = Remote $remoteCmd
Write-Host '---- End of server output ----' -ForegroundColor Cyan

Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue

if ($code -ne 0) {
    Write-Host ''
    Write-Host 'The release did NOT complete. Read the STOPPED line above. The server keeps the previous working version.' -ForegroundColor Red
    exit 1
}
Write-Host ''
Write-Host 'Release complete. Open the staff site, press Ctrl+F5 once, and sign in ONCE.' -ForegroundColor Green
Write-Host "If anything looks wrong:  $BatName -Rollback"
exit 0