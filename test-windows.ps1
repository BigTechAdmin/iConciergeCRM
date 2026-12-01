# =============================================================================
# Runs the automated self-tests. Loads your saved connection settings, then
# builds throwaway copies of the database, tests every module, and removes them.
# Output is shown on screen AND saved to selftest-log.txt.
#
# Three suites run in turn:
#   * Property  (selftest.js)  - register, addressing, subdivision, imports, GIS
#   * Rates     (ratestest.js) - levy, balances, rebates, receipting, GL, EOFY...
#   * Customer  (custtest.js)  - people/orgs, duplicates, links, merge, delete
#   * Access    (authtest.js)  - auth required, role permissions, login lockout
#   * Migration (migrationtest.js) - load a legacy roll, reconcile to the cent
#   * Statutory (statutorytest.js) - NSW rating maths vs worked examples
#   * Finance   (financetest.js) - general ledger: journals, statements, periods
# =============================================================================
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location -LiteralPath $root
$log = Join-Path $root 'selftest-log.txt'
"LGERP self-test run: $(Get-Date)" | Out-File -LiteralPath $log -Encoding utf8

function Say($msg, $colour = 'Gray') {
  Write-Host $msg -ForegroundColor $colour
  $msg | Out-File -LiteralPath $log -Append -Encoding utf8
}

try {
  if (-not (Test-Path -LiteralPath "$root\local-config.ps1")) { throw "local-config.ps1 not found. Please run Setup.bat first." }
  . "$root\local-config.ps1"   # sets $env:DATABASE_URL etc.

  if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw "Node.js was not found. Install the LTS from nodejs.org, then run Setup.bat." }
  if (-not (Test-Path -LiteralPath "$root\apps\api\dist\main.js")) { throw "The server isn't built yet. Please run Setup.bat first." }
  if (-not (Test-Path -LiteralPath "$root\db\node_modules\pg")) { throw "Database tools aren't installed. Please run Setup.bat first." }
  if (-not $env:DATABASE_URL) { throw "No database connection is configured. Please run Setup.bat first." }

  # LGERP_ENVIRONMENT IS DELIBERATELY NOT SET HERE, AND IT IS WORTH SAYING WHY,
  # because the opposite looks obviously right.
  #
  # local-config.ps1 is dot-sourced above for DATABASE_URL, and production is
  # what an install with no LGERP_ENVIRONMENT IS - so every API the suites below
  # spin up resolves itself as production and the outbound guard is not
  # installed. Setting 'selftest' here to close that would BREAK the suites: the
  # Customer suite asserts that a Graph sendMail request really arrived at its
  # mock endpoint (custtest.js), and the Accounts Receivable suite waits for a
  # dunning notice to be genuinely delivered by the background worker
  # (artest.js). Both are proving that sending WORKS, which a blocked
  # environment cannot do.
  #
  # What keeps this safe is not the guard, it is the destinations: every suite
  # points the product's own provider settings at a recording server on
  # 127.0.0.1 and works in throwaway databases it creates and drops. No suite is
  # given a real provider. If one ever is, this line is where the guard would go
  # and those two suites would need their own way to opt out of it.

  Say "Running the LGERP self-tests (this takes about a minute)..." 'Magenta'

  Push-Location -LiteralPath "$root\db"

  $suites = @(
    @{ Name = 'Property';       File = 'selftest.js' },
    @{ Name = 'Rates';          File = 'ratestest.js' },
    @{ Name = 'Customer';       File = 'custtest.js' },
    @{ Name = 'Access control'; File = 'authtest.js' },
    @{ Name = 'Data migration'; File = 'migrationtest.js' },
    @{ Name = 'Statutory examples'; File = 'statutorytest.js' },
    @{ Name = 'Finance (GL)';   File = 'financetest.js' },
    @{ Name = 'Accounts Receivable'; File = 'artest.js' },
    @{ Name = 'Accounts Payable'; File = 'aptest.js' },
    @{ Name = 'Fixed Assets'; File = 'assettest.js' },
    @{ Name = 'Onboarding / migration wizard'; File = 'onboardtest.js' },
    @{ Name = 'Annual financial statements (GPFS)'; File = 'gpfstest.js' },
    @{ Name = 'Service Requests / CRM'; File = 'srtest.js' },
    @{ Name = 'Fees & Charges'; File = 'feestest.js' },
    @{ Name = 'Payments & transactions'; File = 'paymenttest.js' },
    @{ Name = 'Cost allocation'; File = 'allocationtest.js' },
    @{ Name = 'Procurement & purchasing'; File = 'procurementtest.js' },
    @{ Name = 'Building & Planning'; File = 'planningtest.js' }
  )

  $failed = @()
  foreach ($s in $suites) {
    Say ""
    Say ("================  " + $s.Name + " module  ================") 'Cyan'
    & node $s.File 2>&1 | Tee-Object -FilePath $log -Append
    if ($LASTEXITCODE -ne 0) { $failed += $s.Name }
  }

  Pop-Location

  Say ""
  Say "============================================================" 'Cyan'
  if ($failed.Count -eq 0) {
    Say "ALL SUITES PASSED - Property, Rates and Customer are all working." 'Green'
  }
  else {
    Say ("SOME SUITES DID NOT PASS: " + ($failed -join ', ') + " - see the details above (and selftest-log.txt).") 'Yellow'
  }
  Say "============================================================" 'Cyan'
}
catch {
  Say ""
  Say ("ERROR: " + $_.Exception.Message) 'Red'
  Say "Nothing was changed. Fix the above and run Test.bat again."
}

Write-Host ""
Read-Host "Press Enter to close"
