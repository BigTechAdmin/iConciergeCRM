# =============================================================================
# LGERP - Configure-Network.
#
# Double-click Configure-Network.bat to run this. It is deliberately SEPARATE
# from Setup.bat and it is deliberately RE-RUNNABLE.
#
# WHY IT IS NOT PART OF SETUP
# ---------------------------
# Setup answers "where is your database" and is run once, by whoever is standing
# in front of the machine on day one. This answers a different question - "is
# anyone other than this PC going to use the system, and under what name" - and
# it gets a different answer at three different moments in a council's life:
#
#   * when they first put it on the network (often weeks after Setup);
#   * when the certificate is renewed (every year, or every 90 days on a public
#     certificate, forever);
#   * when the resident app is opened up beyond the council's own LAN.
#
# Burying that inside first-run setup would mean a certificate renewal required
# re-running database setup, which nobody sensible would do.
#
# WHAT IT WRITES, AND WHERE
# -------------------------
# It writes local-network.ps1, NOT local-config.ps1. That is on purpose:
# Setup.bat REPLACES local-config.ps1 wholesale every time it runs, so network
# settings written there would silently vanish the next time somebody re-ran
# Setup - which is exactly the sort of failure that gets diagnosed as "the
# certificate stopped working". A separate file survives.
#
# Both launchers load it. local-network.ps1 holds only settings that are safe
# for the plain Start.bat as well as the secure launcher; the two settings that
# are NOT safe in general - TRUST_PROXY and the localhost binding - are set by
# start-secure-windows.ps1 alone, in the child process, and never written to a
# file. See the long note in proxy\proxy.cjs for why that separation is the
# whole safety argument.
#
# SECRETS ARE GENERATED, NOT ASKED FOR
# ------------------------------------
# METRICS_TOKEN and DOWNLOAD_TICKET_SECRET are random 32-byte values made here.
# Asking a human to invent a secret produces "council2024"; asking them to
# invent two produces "council2024" twice. Existing values are kept on a re-run,
# because regenerating DOWNLOAD_TICKET_SECRET would invalidate every print and
# export link a staff member currently has open.
# =============================================================================
$ErrorActionPreference = 'Stop'
# See the note in backup-windows.ps1: under PowerShell 7.4+ a non-zero exit from
# a native command becomes a terminating error, which would make every
# `if ($LASTEXITCODE -ne 0)` below unreachable and replace a sentence written for
# the operator with a stack trace.
if ($PSVersionTable.PSVersion.Major -ge 7) { $PSNativeCommandUseErrorActionPreference = $false }
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location -LiteralPath $root

$NetworkConfig = Join-Path $root 'local-network.ps1'
$CertDir       = Join-Path $root 'certs'

function Write-Title($text) {
  Write-Host ''
  Write-Host ('=' * 63) -ForegroundColor Magenta
  Write-Host " $text" -ForegroundColor Magenta
  Write-Host ('=' * 63) -ForegroundColor Magenta
}
function Write-Head($text) {
  Write-Host ''
  Write-Host $text -ForegroundColor Cyan
  Write-Host ('-' * $text.Length) -ForegroundColor Cyan
}
function Write-Do($t)   { Write-Host "  $t" }
function Write-Warn($t) { Write-Host "  $t" -ForegroundColor Yellow }
function Write-Good($t) { Write-Host "  $t" -ForegroundColor Green }
function Write-Bad($t)  { Write-Host "  $t" -ForegroundColor Red }

function New-Secret {
  $bytes = New-Object 'System.Byte[]' 32
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  return [Convert]::ToBase64String($bytes)
}

# EVERY VALUE THIS SCRIPT WRITES GOES BETWEEN SINGLE QUOTES, AND A VALUE
# CONTAINING AN APOSTROPHE CLOSES THAT QUOTE EARLY.
#
# local-network.ps1 is not data. It is PowerShell, and Start-Secure.bat
# DOT-SOURCES it, so a single apostrophe anywhere in it does not produce a wrong
# setting - it produces a file that will not load at all, and the secure front
# door then stops starting with a parse error naming a line nobody typed.
#
# Two values reach this on an ordinary install. The certificate path is built
# from the install folder, so unzipping into C:\Users\O'Brien\LGERP is enough
# (that is an ordinary Windows home folder, and it is the same apostrophe the
# four start launchers already escape for the same reason). The certificate
# password is typed by the operator and can be anything at all.
#
# Doubling it is how a single-quoted PowerShell string carries one.
function ConvertTo-PsLiteral([string] $Value) { return $Value.Replace("'", "''") }

# Read a value back out of a previous local-network.ps1 so a re-run keeps the
# secrets it generated last time. Parsing our own generated file with a regex is
# safe because we are the only thing that writes it, and it beats dot-sourcing a
# script whose contents we would then be executing.
function Get-ExistingSetting([string] $Name) {
  if (-not (Test-Path -LiteralPath $NetworkConfig)) { return $null }
  # Built by concatenation rather than interpolation: a pattern containing both
  # `$` and `'` is exactly the sort of string that goes wrong quietly inside a
  # double-quoted PowerShell literal.
  $pattern = '^\$env:' + [regex]::Escape($Name) + '\s*=\s*''(.*)''$'
  $line = Select-String -LiteralPath $NetworkConfig -Pattern $pattern -ErrorAction SilentlyContinue |
          Select-Object -First 1
  # Undo the doubling ConvertTo-PsLiteral applied on the way in. Without this a
  # re-run would read a certificate password back one apostrophe wider each time
  # and hand the front door a password that has never been right.
  if ($line) { return $line.Matches[0].Groups[1].Value.Replace("''", "'") }
  return $null
}

function Read-YesNo([string] $Question, [bool] $DefaultYes) {
  $hint = if ($DefaultYes) { '[Y/n]' } else { '[y/N]' }
  while ($true) {
    $a = (Read-Host "  $Question $hint").Trim()
    if (-not $a) { return $DefaultYes }
    if ($a -match '^[Yy]') { return $true }
    if ($a -match '^[Nn]') { return $false }
  }
}

# Is this window elevated? Ports below 1024 need it, and finding out at the end
# is much worse than finding out at the start.
function Test-Administrator {
  try {
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    return (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole(
      [Security.Principal.WindowsBuiltInRole]::Administrator)
  } catch { return $false }
}

# The machine's own fully-qualified name, as a sensible default to offer.
function Get-MachineFqdn {
  try {
    $cs = Get-CimInstance Win32_ComputerSystem
    if ($cs.Domain -and $cs.Domain -ne 'WORKGROUP') { return "$($cs.DNSHostName).$($cs.Domain)".ToLower() }
    return $cs.DNSHostName.ToLower()
  } catch { return $env:COMPUTERNAME.ToLower() }
}

# -----------------------------------------------------------------------------

Write-Title 'LGERP - Network and certificate settings'
Write-Do 'This sets up secure (https) access so that other computers and phones can'
Write-Do 'use LGERP safely. Run it again whenever your certificate is renewed.'
Write-Host ''

if (-not (Test-Path -LiteralPath (Join-Path $root 'local-config.ps1'))) {
  Write-Bad 'Setup has not been run on this computer yet.'
  Write-Do  'Double-click Setup.bat first, then come back to this.'
  Write-Host ''
  Read-Host '  Press Enter to close'
  exit 1
}

# ---- Question 1: is this actually needed? ------------------------------------
Write-Head 'Who is going to use this system?'
Write-Do 'If LGERP is only ever used ON THIS COMPUTER, you do not need any of this.'
Write-Do 'Start.bat already keeps everything on this machine and nothing crosses the'
Write-Do 'network at all.'
Write-Host ''
$shared = Read-YesNo 'Will other computers or phones use this system?' $true
if (-not $shared) {
  Write-Host ''
  Write-Good 'Nothing to do, then. Keep using Start.bat.'
  Write-Do   'Run this again if that ever changes.'
  Write-Host ''
  Read-Host '  Press Enter to close'
  exit 0
}

# ---- Question 2: the names people will type ----------------------------------
$fqdn = Get-MachineFqdn
$prevResident = Get-ExistingSetting 'LGERP_RESIDENT_HOST'
$prevStaff    = Get-ExistingSetting 'LGERP_STAFF_HOST'

Write-Head 'What address will people type?'
Write-Do 'LGERP is two separate apps, and each one needs a web address of its own.'
Write-Do 'They cannot share one, because each is built to occupy a whole site: they'
Write-Do 'would overwrite each other''s files and each other''s stored data.'
Write-Host ''
Write-Do 'Ask whoever runs your DNS for two names pointing at this computer. They are'
Write-Do 'two lines in a zone file and cost nothing. For example:'
Write-Do '    my.yourcouncil.nsw.gov.au        <- residents'
Write-Do '    staff.yourcouncil.nsw.gov.au     <- council staff'
Write-Host ''
Write-Do "This computer's own name is: $fqdn"
Write-Host ''

$defaultResident = if ($prevResident) { $prevResident } else { $fqdn }
$residentHost = (Read-Host "  Address for RESIDENTS [$defaultResident]").Trim().ToLower()
if (-not $residentHost) { $residentHost = $defaultResident }

$defaultStaff = if ($prevStaff) { $prevStaff } elseif ($residentHost -ne $fqdn) { $fqdn } else { '' }
$staffPrompt = if ($defaultStaff) { "  Address for STAFF [$defaultStaff]" } else { '  Address for STAFF (Enter if you only have one name)' }
$staffHost = (Read-Host $staffPrompt).Trim().ToLower()
if (-not $staffHost) { $staffHost = $defaultStaff }

# ---- The one-name fallback ---------------------------------------------------
#
# An origin is the scheme, the host AND the port. Two ports on one name are two
# separate origins as far as every browser is concerned: separate stored data,
# separate service worker scopes, no collision - and one certificate covers both
# because it is the same name. So a council with only one DNS name is not stuck;
# they just get a port number in the staff bookmark.
$staffPort = 443
if (-not $staffHost -or $staffHost -eq $residentHost) {
  $staffHost = $residentHost
  $staffPort = 8443
  Write-Host ''
  Write-Warn 'Only one address, so staff will use a port number as well:'
  Write-Do   "    residents   https://$residentHost/"
  Write-Do   "    staff       https://$staffHost`:8443/"
  Write-Do   'That works properly and one certificate covers both. If you would rather'
  Write-Do   'staff had a clean address, ask for a second DNS name and run this again.'
}

$hostnames = @($residentHost)
if ($staffHost -ne $residentHost) { $hostnames += $staffHost }

# ---- Administrator rights ----------------------------------------------------
if (-not (Test-Administrator)) {
  Write-Host ''
  Write-Warn 'This window is not running as administrator.'
  Write-Do   'Making a certificate and opening port 443 both need it.'
  Write-Do   'Close this window, right-click Configure-Network.bat and choose'
  Write-Do   '"Run as administrator", then start again.'
  Write-Host ''
  if (-not (Read-YesNo 'Carry on anyway?' $false)) { exit 1 }
}

# ---- Question 3: the certificate ---------------------------------------------
$cert = & (Join-Path $root 'certificate-helper.ps1') -Hostnames $hostnames -CertDir $CertDir
if (-not $cert) {
  Write-Host ''
  Write-Bad 'No certificate was set up, so nothing has been changed.'
  Write-Do  'Run Configure-Network.bat again when you have one, or run it as administrator'
  Write-Do  'so it can make one for you.'
  Write-Host ''
  Read-Host '  Press Enter to close'
  exit 1
}

# ---- Secrets: generated once, then kept --------------------------------------
$metricsToken   = Get-ExistingSetting 'METRICS_TOKEN'
if (-not $metricsToken) { $metricsToken = New-Secret }
$downloadSecret = Get-ExistingSetting 'DOWNLOAD_TICKET_SECRET'
if (-not $downloadSecret) { $downloadSecret = New-Secret }

# ---- The addresses, in the form everything else needs them -------------------
$residentUrl = "https://$residentHost"
$staffUrl    = if ($staffPort -eq 443) { "https://$staffHost" } else { "https://$staffHost`:$staffPort" }

# CORS_ORIGINS closes the wide-open default (unset means the API reflects ANY
# origin back). The two https addresses are listed even though every request the
# apps make is now same-origin - belt and braces costs nothing and this is the
# setting an auditor looks for.
#
# The two http://localhost entries are deliberate and are not a hole: they keep
# plain Start.bat working on this machine, where the apps really are on
# http://localhost:5173 and http://localhost:8081 talking to
# http://localhost:3000, which IS cross-origin and would otherwise be blocked
# the moment this file exists. A localhost origin is only reachable from this
# computer, so allowing it grants nothing to the network.
$corsOrigins = @($residentUrl, $staffUrl, 'http://localhost:5173', 'http://localhost:8081') |
               Select-Object -Unique

# ---- Write it down -----------------------------------------------------------
$lines = @(
  '# =============================================================================',
  '# LGERP network settings. Written by Configure-Network.bat.',
  '#',
  '# CONTAINS SECRETS. Do not email this file, and do not include it when you zip',
  '# the LGERP folder to send to support.',
  '#',
  '# Both Start.bat and Start-Secure.bat load this file. Everything in it is safe',
  '# for either. The two settings that are NOT safe in general - TRUST_PROXY, and',
  '# binding the servers to localhost - are set by Start-Secure.bat itself, in the',
  '# processes it starts, and are never written here. That pairing is what stops a',
  '# machine ending up trusting X-Forwarded-For with no proxy in front of it.',
  '#',
  ('# Written {0}' -f (Get-Date).ToString('yyyy-MM-dd HH:mm')),
  '# =============================================================================',
  '',
  '# --- The addresses people type ---',
  ("`$env:LGERP_RESIDENT_HOST = '{0}'" -f (ConvertTo-PsLiteral $residentHost)),
  ("`$env:LGERP_RESIDENT_PORT = '443'"),
  ("`$env:LGERP_STAFF_HOST = '{0}'" -f (ConvertTo-PsLiteral $staffHost)),
  ("`$env:LGERP_STAFF_PORT = '{0}'" -f (ConvertTo-PsLiteral $staffPort)),
  '# Port 80 exists only to bounce people from http:// to https://. Set this to',
  '# off if something else on this computer (IIS, for instance) owns port 80.',
  "`$env:LGERP_HTTP_REDIRECT_PORT = '80'",
  '',
  '# --- Where each app should look for the API ---',
  '# Behind the front door the API shares each app''s own address, so these are',
  '# each app''s own origin. Start-Secure.bat hands the right one to each app;',
  '# plain Start.bat ignores them, which is why they are not called LGERP_API_URL.',
  ("`$env:LGERP_RESIDENT_API_URL = '{0}'" -f (ConvertTo-PsLiteral $residentUrl)),
  ("`$env:LGERP_STAFF_API_URL = '{0}'" -f (ConvertTo-PsLiteral $staffUrl)),
  '',
  '# --- Security ---',
  '# Without CORS_ORIGINS the API accepts requests from any website at all.',
  ("`$env:CORS_ORIGINS = '{0}'" -f (ConvertTo-PsLiteral ($corsOrigins -join ','))),
  '# Without METRICS_TOKEN anyone who can reach the API can read /metrics.',
  ("`$env:METRICS_TOKEN = '{0}'" -f (ConvertTo-PsLiteral $metricsToken)),
  '# Signs download, print and export links. Keep this value: changing it breaks',
  '# every link a staff member currently has open.',
  ("`$env:DOWNLOAD_TICKET_SECRET = '{0}'" -f (ConvertTo-PsLiteral $downloadSecret)),
  ''
)

if ($cert.PSObject.Properties.Name -contains 'Pfx' -and $cert.Pfx) {
  $lines += @(
    '# --- Certificate (.pfx) ---',
    ("`$env:LGERP_TLS_PFX = '{0}'" -f (ConvertTo-PsLiteral $cert.Pfx)),
    ("`$env:LGERP_TLS_PFX_PASSWORD = '{0}'" -f (ConvertTo-PsLiteral $cert.Password)),
    ''
  )
} else {
  $lines += @(
    '# --- Certificate (.pem) ---',
    ("`$env:LGERP_TLS_CERT = '{0}'" -f (ConvertTo-PsLiteral $cert.Pem)),
    ("`$env:LGERP_TLS_KEY = '{0}'" -f (ConvertTo-PsLiteral $cert.Key)),
    ''
  )
}

# HSTS tells browsers to refuse plain http to these names. It is left OFF with a
# self-signed certificate because it also removes the "continue anyway" link,
# which would lock everyone out. The front door enforces this too - it checks the
# certificate it is actually serving, so this cannot be got wrong by editing.
$lines += @(
  '# --- Force https in browsers (HSTS) ---',
  ('# ' + $(if ($cert.SelfSigned) {
      'OFF: with a self-signed certificate this would remove the "continue anyway"'
    } else {
      'ON for one day at a time. Raise LGERP_HSTS_MAX_AGE to 31536000 (a year) once'
    })),
  ('# ' + $(if ($cert.SelfSigned) {
      'link in every browser and nobody could get in.'
    } else {
      'you are confident renewals happen reliably.'
    })),
  ("`$env:LGERP_HSTS = '{0}'" -f (ConvertTo-PsLiteral $(if ($cert.SelfSigned) { 'off' } else { 'on' }))),
  "`$env:LGERP_HSTS_MAX_AGE = '86400'",
  ''
)

Set-Content -LiteralPath $NetworkConfig -Value ($lines -join "`r`n") -Encoding UTF8

# Lock the file down to administrators and SYSTEM. It now holds a certificate
# password and two signing secrets, on a machine that may well have every staff
# member as a local user.
try {
  $acl = Get-Acl $NetworkConfig
  $acl.SetAccessRuleProtection($true, $false)
  # @() forces a copy before iterating: removing rules while enumerating the live
  # collection is undefined behaviour and skips entries.
  foreach ($rule in @($acl.Access)) { $acl.RemoveAccessRule($rule) | Out-Null }
  foreach ($who in 'BUILTIN\Administrators', 'NT AUTHORITY\SYSTEM') {
    $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule(
      $who, 'FullControl', 'Allow')))
  }
  Set-Acl -Path $NetworkConfig -AclObject $acl
} catch {
  Write-Warn 'Could not restrict who can read local-network.ps1. It holds secrets -'
  Write-Warn 'check its permissions yourself if this PC has several user accounts.'
}

# ---- The firewall ------------------------------------------------------------
#
# The three real servers are told to listen on localhost only by
# Start-Secure.bat, but the two static servers cannot yet honour that (see
# RUNBOOK.md). Until they can, these rules are what stops somebody bypassing the
# secure front door by going straight to http://<this pc>:5173 and reading
# council data over plain HTTP. Blocking rules win over allow rules in Windows
# Firewall, so this holds even if some other rule opens the ports.
Write-Head 'Windows Firewall'
$fwOk = $true
try {
  foreach ($r in @(
      @{ Name = 'LGERP secure front door (443)'; Port = 443; Action = 'Allow' },
      @{ Name = 'LGERP http redirect (80)';      Port = 80;  Action = 'Allow' },
      @{ Name = 'LGERP staff front door (8443)'; Port = 8443; Action = 'Allow' },
      @{ Name = 'LGERP block direct API (3000)';       Port = 3000; Action = 'Block' },
      @{ Name = 'LGERP block direct staff app (5173)'; Port = 5173; Action = 'Block' },
      @{ Name = 'LGERP block direct resident app (8081)'; Port = 8081; Action = 'Block' })) {
    # THE TWO KINDS OF RULE DO NOT GET THE SAME PROFILES.
    #
    # An Allow rule on -Profile Any opens the port on the PUBLIC profile too, and
    # Windows puts a network on Public whenever it cannot identify it: a hotel
    # wifi, a phone hotspot, a site visit, or simply the first boot after a
    # network card change, before anybody answers the "should this PC be
    # discoverable" prompt. On a council laptop that is the whole system
    # answering the room. Domain and Private are the networks this is for.
    #
    # The Block rules stay on Any on purpose: blocking more widely than strictly
    # needed costs nothing, and 3000, 5173 and 8081 are how the parts of LGERP
    # talk to each other on this machine and must not be reachable from anywhere.
    $ruleProfiles = if ($r.Action -eq 'Allow') { 'Domain,Private' } else { 'Any' }
    Get-NetFirewallRule -DisplayName $r.Name -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue
    New-NetFirewallRule -DisplayName $r.Name -Direction Inbound -Protocol TCP `
      -LocalPort $r.Port -Action $r.Action -Profile $ruleProfiles -ErrorAction Stop | Out-Null
  }
  Write-Good 'Opened 80, 443 and 8443 on the Domain and Private networks; blocked'
  Write-Good 'direct access to 3000, 5173 and 8081 everywhere.'
  Write-Do   'The open ports are deliberately NOT opened on the Public profile. If this'
  Write-Do   'PC is ever on a network Windows does not recognise, LGERP stops answering'
  Write-Do   'it rather than serving the council register to whoever is on that network.'
  Write-Do   'Those three are how the parts of LGERP talk to each other on this computer.'
  Write-Do   'Reaching them from the network would bypass the secure front door entirely.'
} catch {
  $fwOk = $false
  Write-Warn 'Could not change the firewall rules (this needs administrator rights).'
  Write-Do   'Ask your IT team to allow inbound TCP 80 and 443 to this computer, and to'
  Write-Do   'BLOCK inbound TCP 3000, 5173 and 8081. Without the block, someone on your'
  Write-Do   'network can bypass https entirely and read council data in the clear.'
}

# ---- Say what happens next ---------------------------------------------------
Write-Title 'Done'
Write-Do 'Settings saved to local-network.ps1.'
Write-Host ''
Write-Good 'From now on, start LGERP with  Start-Secure.bat  (not Start.bat).'
Write-Host ''
Write-Do 'People use these addresses:'
Write-Do "    Residents   $residentUrl/"
Write-Do "    Staff       $staffUrl/"
Write-Host ''
if ($cert.SelfSigned) {
  Write-Warn 'Remember: the certificate on this machine signed itself, so browsers will'
  Write-Warn 'warn until IT deploys it. The file to give them is:'
  Write-Do   "    $($cert.Cer)"
  Write-Host ''
}
Write-Do 'Two things no script can do for you:'
Write-Do '  1. DNS. Someone has to make those names point at this computer.'
Write-Do '  2. Certificate renewal. Put a reminder in a calendar and run this again'
Write-Do '     when the new certificate arrives - nothing else needs to change.'
Write-Host ''
Write-Do 'RUNBOOK.md has the "how do I check it is really working" steps.'
Write-Host ''
Read-Host '  Press Enter to close'
