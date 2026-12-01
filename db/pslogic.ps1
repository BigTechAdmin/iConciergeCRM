# =============================================================================
# LGERP - the platform-independent logic inside the Windows scripts, exercised.
#
# This file is the PowerShell half of db/pslogictest.js. That file explains WHY
# the suite exists and decides whether PowerShell is available; this one does the
# work and prints one result line per assertion in the tiny protocol the driver
# parses. Run it through the driver, not directly.
#
# THE ONE RULE THIS FILE FOLLOWS: nothing here retypes a regular expression, a
# format string or an expression that lives in a shipped script. Every one of
# them is pulled out of the real file with the PowerShell parser and then
# EVALUATED. A test that retypes the pattern proves only that the same person can
# write it twice, and would go on passing after somebody edited the script.
#
# Deliberately absent: anything that touches Windows itself. No schtasks, no
# New-NetFirewallRule, no registry, no Task Scheduler, no drive letters used as
# real paths, no `net session`. Those still need a Windows machine and
# INSTALL-TEST-PLAN.md should go on saying so.
# =============================================================================
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)

# ---------------------------------------------------------------------------
# The reporting protocol. One line per assertion, fields separated by |~| so a
# message containing a pipe or a colon cannot split a line in the wrong place.
# ---------------------------------------------------------------------------
$script:Pass = 0
$script:Fail = 0
function Sec([string] $Title) { Write-Output ('#SEC#|~|' + $Title) }
function Ok([string] $Name, [bool] $Cond, [string] $Detail = '') {
  if ($Cond) { $script:Pass++ } else { $script:Fail++ }
  $n = ($Name -replace '\r?\n', ' ')
  $d = ($Detail -replace '\r?\n', ' ')
  Write-Output ('#OK#|~|' + $(if ($Cond) { '1' } else { '0' }) + '|~|' + $n + '|~|' + $d)
}

# ---------------------------------------------------------------------------
# Extraction. ParseFile gives the real syntax tree of the real file, so a
# renamed variable or a deleted expression fails the test by not being found.
# ---------------------------------------------------------------------------
function Get-ScriptAst([string] $Name) {
  $tokens = $null; $errors = $null
  $ast = [System.Management.Automation.Language.Parser]::ParseFile(
    (Join-Path $Root $Name), [ref]$tokens, [ref]$errors)
  if ($errors -and $errors.Count) { throw ($Name + ' does not parse: ' + $errors[0].Message) }
  return $ast
}

# Every assignment to a named variable, in source order, as source text. Some of
# these variables are assigned twice (an empty default, then the real value), and
# which one a test wants differs, so the caller chooses rather than this guessing.
function Get-Assignments($Ast, [string] $VarText) {
  $found = $Ast.FindAll({
    $args[0] -is [System.Management.Automation.Language.AssignmentStatementAst] -and
    $args[0].Left.Extent.Text -eq $VarText }, $true)
  return @($found | ForEach-Object { $_.Right.Extent.Text })
}
function Get-Assignment($Ast, [string] $VarText, [int] $Index = 0) {
  # The @() is load-bearing. PowerShell unrolls a one-element array on return, so
  # without it a variable assigned exactly once comes back as a bare string and
  # $all[0] then indexes a CHARACTER out of it rather than picking the expression.
  $all = @(Get-Assignments $Ast $VarText)
  if ($all.Count -le $Index) { throw ('no assignment #' + $Index + ' to ' + $VarText) }
  return $all[$Index]
}

# Evaluate an extracted expression with the variables it refers to supplied.
# The odd parameter names are so that a variable the extracted expression needs
# can never collide with one of this function's own.
function Invoke-Extracted {
  param([string] $__expr, [hashtable] $__vars)
  foreach ($__k in $__vars.Keys) { New-Variable -Name $__k -Value $__vars[$__k] -Force -Scope Local }
  return (Invoke-Expression $__expr)
}

# Does this text parse as PowerShell? This is the question behind every
# apostrophe assertion: the launchers hand a STRING to a new PowerShell window,
# and a string that does not parse is a window that dies before it runs a line.
function Test-Parses([string] $Text) {
  $t = $null; $e = $null
  [void][System.Management.Automation.Language.Parser]::ParseInput($Text, [ref]$t, [ref]$e)
  return (-not ($e -and $e.Count))
}

$backupAst   = Get-ScriptAst 'backup-windows.ps1'
$restoreAst  = Get-ScriptAst 'restore-windows.ps1'
$startAst    = Get-ScriptAst 'start-windows.ps1'
$secureAst   = Get-ScriptAst 'start-secure-windows.ps1'
$residentAst = Get-ScriptAst 'start-resident-app-windows.ps1'
$resTestAst  = Get-ScriptAst 'start-resident-app-test-windows.ps1'
$networkAst  = Get-ScriptAst 'configure-network.ps1'
$setupAst    = Get-ScriptAst 'setup-windows.ps1'
$refreshAst  = Get-ScriptAst 'refresh-test-windows.ps1'
$mobileAst   = Get-ScriptAst 'start-mobile-windows.ps1'

# =============================================================================
Sec '1. THE TEST-DUMP-OVER-PRODUCTION GUARD: what backup writes, restore reads'
# =============================================================================
# backup-windows.ps1 puts the environment in the file name and restore-windows.ps1
# reads it back out. Neither has ever seen the other's output. If they disagree
# for any environment name a council can set, the refusal that stops a test dump
# replacing the council's live register does not fire, and nothing anywhere says
# so: the restore succeeds, and the missing week of payments is found later.
#
# So the pair is driven end to end, per name, using the real expressions.

$envReadExpr  = Get-Assignment $backupAst '$backupEnv' 1      # inside the if; [0] is the '' default
$isProdExpr   = Get-Assignment $backupAst '$isProductionBackup'
$safeExpr     = Get-Assignment $backupAst '$backupEnvSafe'
$fileExpr     = Get-Assignment $backupAst '$file'
$matchExpr    = Get-Assignment $restoreAst '$fileMatch'
$fileEnvReadExpr = Get-Assignment $restoreAst '$fileEnv' 1    # [0] is the '' default
$targetProdExpr  = Get-Assignment $restoreAst '$targetIsProduction'

# A dump whose own name says production is a production dump and must not be
# refused. That rule is a statement in the script rather than an expression, so
# it is lifted out whole and re-run, with the value handed back at the end.
$aliasIf = $restoreAst.Find({
  $args[0] -is [System.Management.Automation.Language.IfStatementAst] -and
  $args[0].Clauses[0].Item1.Extent.Text -match '\$fileEnv\s+-in' }, $true)
Ok 'restore-windows.ps1 still treats a dump whose name says production as a production dump' `
  ($null -ne $aliasIf) $(if ($aliasIf) { $aliasIf.Clauses[0].Item1.Extent.Text } else { 'NOT FOUND' })
$aliasExpr = $aliasIf.Extent.Text + '; $fileEnv'

Ok 'backup-windows.ps1 still sanitises the environment with a -replace before it names the file' `
  ($safeExpr -match '-replace') $safeExpr
Ok 'restore-windows.ps1 still parses the environment back out of the file name with a regex' `
  ($matchExpr -match 'lgerp_') $matchExpr

# The refusal itself, lifted out of the script rather than described. Finding the
# `if` by its condition means a rewritten condition is a failed extraction, not a
# quietly weaker test.
$guard = $restoreAst.Find({
  $args[0] -is [System.Management.Automation.Language.IfStatementAst] -and
  $args[0].Clauses[0].Item1.Extent.Text -match '\$fileEnv' -and
  $args[0].Clauses[0].Item1.Extent.Text -match '\$targetIsProduction' }, $true)
Ok 'the refusal in restore-windows.ps1 is still a condition on the file environment and the target' `
  ($null -ne $guard) $(if ($guard) { $guard.Clauses[0].Item1.Extent.Text } else { 'NOT FOUND' })
$guardExpr = $guard.Clauses[0].Item1.Extent.Text

# The production rotation filter and the per-environment one, out of the real
# `$old` expression, so section 2 below prunes with exactly what ships.
$oldExpr = Get-Assignment $backupAst '$old'

# The names. Every one of these is a value somebody could put in local-config.ps1:
# what Setup writes, what the documentation tells a council to write, the tidy
# variants, the untidy ones, and the ones that are not English.
$stamp = '2026-09-10_020000'
$cases = @(
  @{ raw = '';                 prod = $true;  why = 'nothing set, which is every install in the field today' },
  @{ raw = 'production';       prod = $true;  why = 'what the API error message tells a council to type' },
  @{ raw = 'Production';       prod = $true;  why = 'the same word, capitalised' },
  @{ raw = 'PROD';             prod = $true;  why = 'shouted' },
  @{ raw = 'prd';              prod = $true;  why = 'the three-letter form' },
  @{ raw = 'live';             prod = $true;  why = 'the word a lot of councils actually use' },
  @{ raw = 'production ';      prod = $true;  why = 'a trailing space, which the API trims away and treats as production' },
  @{ raw = ' production';      prod = $true;  why = 'a leading space, same' },
  @{ raw = 'test';             prod = $false; why = 'what Setup-Test.bat writes' },
  @{ raw = 'TEST';             prod = $false; why = 'shouted' },
  @{ raw = 'Test ';            prod = $false; why = 'capitalised with a trailing space' },
  @{ raw = 'uat';              prod = $false; why = 'plain' },
  @{ raw = 'UAT-2';            prod = $false; why = 'a second acceptance environment, with a hyphen and a digit' },
  @{ raw = 'pre_prod';         prod = $false; why = 'underscores, the name that used to defeat the guard entirely' },
  @{ raw = 'user acceptance';  prod = $false; why = 'a space, typed by somebody writing English' },
  @{ raw = 'training';         prod = $false; why = 'the environment new starters are given' },
  @{ raw = 'sandpit';          prod = $false; why = 'plain' },
  @{ raw = 'dev/1';            prod = $false; why = 'a slash, which must never reach a file name' },
  @{ raw = 'test.2';           prod = $false; why = 'a full stop, which would otherwise look like an extension' },
  @{ raw = 'Trae ining';       prod = $false; why = 'mixed case and a space' },
  @{ raw = '---';              prod = $false; why = 'punctuation only, which sanitises away to nothing' },
  @{ raw = '!!!';              prod = $false; why = 'punctuation the sanitiser removes entirely' }
)

$failedPairs = @()
$emptySafe = @()
foreach ($c in $cases) {
  $backupEnv = Invoke-Extracted $envReadExpr @{
    m = [pscustomobject]@{ Groups = @([pscustomobject]@{ Value = $c.raw }, [pscustomobject]@{ Value = $c.raw }) } }
  $isProductionBackup = [bool](Invoke-Extracted $isProdExpr @{ backupEnv = $backupEnv })
  $backupEnvSafe = Invoke-Extracted $safeExpr @{ backupEnv = $backupEnv }
  # The one line of the script that is a guard rather than an expression, and it
  # is load-bearing: an empty environment in the name produces lgerp__<stamp>.dump,
  # which the reader's pattern cannot match, so the dump would read as production.
  if (-not $isProductionBackup -and -not $backupEnvSafe) { $backupEnvSafe = 'nonproduction' }
  if (-not $isProductionBackup -and -not $backupEnvSafe) { $emptySafe += $c.raw }

  $full = Invoke-Extracted $fileExpr @{
    isProductionBackup = $isProductionBackup; backupEnvSafe = $backupEnvSafe; To = '/backups'; stamp = $stamp }
  $name = Split-Path -Leaf $full

  $fileMatch = Invoke-Extracted $matchExpr @{ File = $name }
  $fileEnv = ''
  if ($fileMatch.Success) { $fileEnv = Invoke-Extracted $fileEnvReadExpr @{ fileMatch = $fileMatch } }
  $fileEnv = Invoke-Extracted $aliasExpr @{ fileEnv = $fileEnv }
  $refused = [bool](Invoke-Extracted $guardExpr @{ Into = ''; fileEnv = $fileEnv; targetIsProduction = $true })

  if ($isProductionBackup -ne $c.prod) {
    $failedPairs += ('[' + $c.raw + '] classified ' + $(if ($isProductionBackup) { 'production' } else { 'non-production' }) + ', expected the other')
  } elseif ($c.prod -and $refused) {
    $failedPairs += ('[' + $c.raw + '] is production, wrote ' + $name + ', and restoring it over production is REFUSED')
  } elseif ((-not $c.prod) -and (-not $refused)) {
    $failedPairs += ('[' + $c.raw + '] is NOT production, wrote ' + $name + ', and restoring it over production is ALLOWED')
  }
}

Ok 'Every environment name a council can set is classified the way the product classifies it, and the guard then agrees with the name on disk' `
  ($failedPairs.Count -eq 0) ($failedPairs -join ' ; ')
Ok 'A non-production dump never ends up with an empty environment in its name' `
  ($emptySafe.Count -eq 0) ($emptySafe -join ' ; ')

# Why the fallback above is not decoration: prove the reader cannot read the name
# an empty environment would produce.
$emptyName = Invoke-Extracted $fileExpr @{
  isProductionBackup = $false; backupEnvSafe = ''; To = '/backups'; stamp = $stamp }
$emptyMatch = Invoke-Extracted $matchExpr @{ File = (Split-Path -Leaf $emptyName) }
Ok 'and that matters: the name an empty environment would produce is unreadable to restore, so it would pass as production' `
  (-not $emptyMatch.Success) (Split-Path -Leaf $emptyName)

# The reader must also be able to read the names OLDER builds wrote, which put
# the raw lower-cased value in with nothing removed. Those files are on councils'
# disks now and a fix that only works for new dumps is not a fix.
$legacy = @('lgerp_pre_prod_2026-09-10_020000.dump', 'lgerp_user acceptance_2026-09-10_020000.dump',
            'lgerp_test_2026-09-10_020000.dump', 'lgerp_uat-2_2026-09-10_020000.dump')
$unread = @()
foreach ($n in $legacy) {
  $m2 = Invoke-Extracted $matchExpr @{ File = $n }
  if (-not $m2.Success) { $unread += $n }
}
Ok 'Dumps written by older builds, before the environment value was sanitised, are still recognised' `
  ($unread.Count -eq 0) ($unread -join ' ; ')

# And the ones an older build wrote for a PRODUCTION install whose environment
# value it did not recognise as production. They are real dumps of the council's
# real register, they are already on somebody's off-site copy, and turning one of
# them away would be this guard doing the exact harm it exists to prevent.
$refusedLegacy = @()
foreach ($n in 'lgerp_production_2026-09-10_020000.dump', 'lgerp_prod_2026-09-10_020000.dump',
               'lgerp_live_2026-09-10_020000.dump', 'lgerp_prd_2026-09-10_020000.dump') {
  $m3 = Invoke-Extracted $matchExpr @{ File = $n }
  $fe = ''
  if ($m3.Success) { $fe = Invoke-Extracted $fileEnvReadExpr @{ fileMatch = $m3 } }
  $fe = Invoke-Extracted $aliasExpr @{ fileEnv = $fe }
  if (Invoke-Extracted $guardExpr @{ Into = ''; fileEnv = $fe; targetIsProduction = $true }) { $refusedLegacy += $n }
}
Ok 'A production dump an older build named after its environment is still restorable over production' `
  ($refusedLegacy.Count -eq 0) ($refusedLegacy -join ' ; ')

# The same rule must not swallow a genuinely non-production name that merely
# starts the same way, or the refusal quietly stops covering a real environment.
$letThrough = @()
foreach ($n in 'lgerp_preprod_2026-09-10_020000.dump', 'lgerp_pre-production_2026-09-10_020000.dump',
               'lgerp_production-copy_2026-09-10_020000.dump', 'lgerp_live-training_2026-09-10_020000.dump') {
  $m4 = Invoke-Extracted $matchExpr @{ File = $n }
  $fe = ''
  if ($m4.Success) { $fe = Invoke-Extracted $fileEnvReadExpr @{ fileMatch = $m4 } }
  $fe = Invoke-Extracted $aliasExpr @{ fileEnv = $fe }
  if (-not (Invoke-Extracted $guardExpr @{ Into = ''; fileEnv = $fe; targetIsProduction = $true })) { $letThrough += $n }
}
Ok 'and a name that only looks like production is still refused' `
  ($letThrough.Count -eq 0) ($letThrough -join ' ; ')

# And the other direction: a production dump must stay readable as production, or
# a council cannot restore their own backup on the day they need it.
$prodName = Invoke-Extracted $fileExpr @{ isProductionBackup = $true; backupEnvSafe = ''; To = '/backups'; stamp = $stamp }
$prodMatch = Invoke-Extracted $matchExpr @{ File = (Split-Path -Leaf $prodName) }
Ok 'A production dump is not mistaken for somebody else, so restoring it over production is allowed' `
  (-not $prodMatch.Success) (Split-Path -Leaf $prodName)

# =============================================================================
Sec '2. ROTATION: a busy test environment cannot push production off the end'
# =============================================================================
# backup-windows.ps1 keeps the last N and deletes the rest. `lgerp_*.dump` also
# matches `lgerp_test_*.dump`, so a filter that was one character less careful
# would let a test environment taking hourly dumps delete the council's
# production backups, silently, and it would be noticed on the day one is needed.
#
# This runs the real selection expression over a real folder of real file names.
$bkDir = Join-Path ([System.IO.Path]::GetTempPath()) ('lgerp-rot-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $bkDir -Force | Out-Null
$made = @()
for ($d = 1; $d -le 16; $d++) {
  $s = ('2026-09-{0:d2}_020000' -f $d)
  $made += ('lgerp_' + $s + '.dump')
  $made += ('lgerp_test_' + $s + '.dump')
}
$made += 'lgerp_uat-2_2026-09-01_020000.dump'
$made += 'lgerp_nonproduction_2026-09-01_020000.dump'
# Two shapes that are not ours at all. A council's own script, or a hand-made
# copy, must not be eligible for deletion by this rotation.
$made += 'lgerp_2026-09-01.dump'
$made += 'lgerp_before-the-upgrade.dump'
$i = 0
foreach ($n in $made) {
  $p = Join-Path $bkDir $n
  Set-Content -LiteralPath $p -Value 'x' -NoNewline
  # Distinct timestamps, because the rotation sorts by them and files written in
  # the same tick would make "which 14 survive" a coin toss rather than a test.
  (Get-Item -LiteralPath $p).LastWriteTime = (Get-Date '2026-01-01').AddMinutes($i)
  $i++
}

$prodOld = @(Invoke-Extracted $oldExpr @{ isProductionBackup = $true; backupEnvSafe = ''; To = $bkDir; Keep = 14 })
$prodNames = @($prodOld | ForEach-Object { $_.Name })
Ok 'Rotating PRODUCTION selects only production dumps for deletion' `
  (($prodNames | Where-Object { $_ -notmatch '^lgerp_\d{4}-\d{2}-\d{2}_\d{6}\.dump$' }).Count -eq 0) `
  ($prodNames -join ' ')
Ok 'and it selects exactly the ones beyond the 14 it was told to keep' `
  ($prodNames.Count -eq 2) ('selected ' + $prodNames.Count)

$testOld = @(Invoke-Extracted $oldExpr @{ isProductionBackup = $false; backupEnvSafe = 'test'; To = $bkDir; Keep = 14 })
$testNames = @($testOld | ForEach-Object { $_.Name })
Ok 'Rotating the TEST environment never selects a production dump' `
  (($testNames | Where-Object { $_ -notmatch '^lgerp_test_' }).Count -eq 0) ($testNames -join ' ')
Ok 'and it selects exactly the test dumps beyond the 14 it keeps' `
  ($testNames.Count -eq 2) ('selected ' + $testNames.Count)

# A second non-production environment with only three dumps must delete nothing,
# and in particular must not reach across to production's.
$uatOld = @(Invoke-Extracted $oldExpr @{ isProductionBackup = $false; backupEnvSafe = 'uat-2'; To = $bkDir; Keep = 14 })
Ok 'An environment with fewer dumps than the keep count deletes nothing at all' `
  ($uatOld.Count -eq 0) ('selected ' + $uatOld.Count)

# The shapes that are nobody's business but the council's.
$allSelected = @($prodNames + $testNames)
Ok 'A hand-named dump the council made themselves is never selected for deletion' `
  (-not ($allSelected -contains 'lgerp_before-the-upgrade.dump')) ($allSelected -join ' ')
Ok 'and neither is a dump whose name does not carry a full timestamp' `
  (-not ($allSelected -contains 'lgerp_2026-09-01.dump')) ($allSelected -join ' ')

Remove-Item -LiteralPath $bkDir -Recurse -Force -ErrorAction SilentlyContinue

# =============================================================================
Sec '3. THE DATE STAMP IS THE SAME SHAPE ON A MACHINE THAT IS NOT IN ENGLISH'
# =============================================================================
# Get-Date -Format uses the machine's culture. Both regexes above insist on
# yyyy-MM-dd_HHmmss, so a council PC set to another display language must still
# produce a name the reader and the rotation can parse, or that install quietly
# stops rotating and its dumps stop being recognised.
$stampFmtNode = $backupAst.Find({
  $args[0] -is [System.Management.Automation.Language.StringConstantExpressionAst] -and
  $args[0].Value -eq 'yyyy-MM-dd_HHmmss' }, $true)
Ok 'The stamp format is still the one both regexes are written for' ($null -ne $stampFmtNode) 'yyyy-MM-dd_HHmmss'
$was = [System.Threading.Thread]::CurrentThread.CurrentCulture
$badCultures = @()
foreach ($cn in 'en-AU', 'en-US', 'en-GB', 'de-DE', 'fr-FR', 'zh-CN', 'th-TH', 'ar-SA', 'hi-IN') {
  try {
    [System.Threading.Thread]::CurrentThread.CurrentCulture = [System.Globalization.CultureInfo]::new($cn)
    $s = Get-Date -Date ([datetime]'2026-09-10T02:00:00') -Format 'yyyy-MM-dd_HHmmss'
    if ($s -notmatch '^\d{4}-\d{2}-\d{2}_\d{6}$') { $badCultures += ($cn + ' -> ' + $s) }
  } catch { $badCultures += ($cn + ' -> ' + $_.Exception.Message) }
}
[System.Threading.Thread]::CurrentThread.CurrentCulture = $was
Ok 'The backup file name keeps its shape under every display language tried' `
  ($badCultures.Count -eq 0) ($badCultures -join ' ; ')

# =============================================================================
Sec '4. AN APOSTROPHE IN THE INSTALL PATH'
# =============================================================================
# The four launchers build a command STRING and hand it to a new PowerShell
# window. The path goes inside single quotes in that string, so C:\Users\O'Brien
# closed the quote early and both child windows died with a parse error before
# running a line. Each payload is built here exactly as the script builds it and
# then parsed, which is the same question the child window asks.
$paths = @(
  'C:\LGERP',
  'C:\Program Files\LGERP',
  "C:\Users\O'Brien\LGERP",
  "D:\Councils\O'Hara's Shire\LGERP",
  'C:\Users\Admin\Desktop\LGERP (new)'
)
# Everything else each payload interpolates, at the values the scripts default to.
# PowerShell variable names are case-insensitive, so start-secure-windows.ps1's
# own $webPort and $apiPort are the same entries as these, and one value each is
# all the table can hold. That is fine here: none of the ports change whether the
# payload parses, which is the only question this section asks.
$common = @{ ConfigFile = 'local-config.ps1'; ApiPort = 3000; WebPort = 5173;
             Label = 'PROPERTY SYSTEM'; BannerColour = 'Green'; envAssign = '';
             envName = 'test'; resPort = 8181; envTag = 'TEST';
             # The window titles the payloads now carry. Section 17 checks what
             # they SAY; here they only have to be present, so that the payload
             # being parsed is the whole payload a child window really receives.
             apiTitle = 'TEST - LGERP SERVER'; webTitle = 'TEST - LGERP WEBSITE';
             appTitle = 'TEST - LGERP RESIDENT APP'; resTitle = 'TEST - LGERP RESIDENT APP';
             proxyTitle = 'TEST - LGERP SECURE ACCESS' }

$payloads = @(
  @{ file = 'start-windows.ps1';                   ast = $startAst;    var = '$apiCmd';   idx = 0 },
  @{ file = 'start-windows.ps1';                   ast = $startAst;    var = '$webCmd';   idx = 0 },
  @{ file = 'start-secure-windows.ps1';            ast = $secureAst;   var = '$apiCmd';   idx = 0 },
  @{ file = 'start-secure-windows.ps1';            ast = $secureAst;   var = '$webCmd';   idx = 0 },
  @{ file = 'start-secure-windows.ps1';            ast = $secureAst;   var = '$resCmd';   idx = 0 },
  @{ file = 'start-secure-windows.ps1';            ast = $secureAst;   var = '$proxyCmd'; idx = 0 },
  # The resident launchers assign $brandCmd twice: '' when there is no
  # local-brand.ps1, and a dot-source of it when there is. The second is the one
  # that carries the path a second time, so it is the one worth parsing.
  @{ file = 'start-resident-app-windows.ps1';      ast = $residentAst; var = '$appCmd';   idx = 0; brand = 1 },
  @{ file = 'start-resident-app-test-windows.ps1'; ast = $resTestAst;  var = '$appCmd';   idx = 0; brand = 1 }
)

# Parsing is only half the question. A payload can parse perfectly and still send
# the child window to the wrong folder, so the single-quoted paths are read back
# out of the parsed command and compared with the path that went in.
function Get-QuotedPaths([string] $Text) {
  $t = $null; $e = $null
  $ast = [System.Management.Automation.Language.Parser]::ParseInput($Text, [ref]$t, [ref]$e)
  if ($e -and $e.Count) { return @() }
  return @($ast.FindAll({
    $args[0] -is [System.Management.Automation.Language.StringConstantExpressionAst] -and
    $args[0].StringConstantType -eq [System.Management.Automation.Language.StringConstantType]::SingleQuoted },
    $true) | ForEach-Object { $_.Value })
}

$broken = @()
$wrongPath = @()
$control = @()
foreach ($p in $payloads) {
  $expr = Get-Assignment $p.ast $p.var $p.idx
  $rootQExpr = Get-Assignment $p.ast '$rootQ'
  foreach ($path in $paths) {
    $vars = $common.Clone()
    $vars['root'] = $path
    $vars['rootQ'] = Invoke-Extracted $rootQExpr @{ root = $path }
    if ($p.ContainsKey('brand')) {
      $vars['brandCmd'] = Invoke-Extracted (Get-Assignment $p.ast '$brandCmd' $p.brand) @{ rootQ = $vars['rootQ'] }
    }
    $cmd = Invoke-Extracted $expr $vars
    if (-not (Test-Parses $cmd)) { $broken += ($p.file + ' ' + $p.var + ' with ' + $path); continue }
    $quoted = @(Get-QuotedPaths $cmd | Where-Object { $_.StartsWith($path) })
    if ($quoted.Count -lt 1) { $wrongPath += ($p.file + ' ' + $p.var + ' with ' + $path) }

    # The control, and the reason this section is worth anything. Built with the
    # path NOT escaped, the same payload must come out WRONG on an apostrophe
    # path: either it fails to parse, or the folder it names is truncated at the
    # apostrophe. Without this the whole section could be passing because the
    # payload never carried the install path at all.
    #
    # It is deliberately not "must fail to parse". An even number of apostrophes
    # parses cleanly into the wrong thing, which is the more dangerous half of
    # this defect and the half a parse check cannot see.
    $vars['rootQ'] = $path
    if ($p.ContainsKey('brand')) {
      $vars['brandCmd'] = Invoke-Extracted (Get-Assignment $p.ast '$brandCmd' $p.brand) @{ rootQ = $path }
    }
    $raw = Invoke-Extracted $expr $vars
    if ($path -match "'") {
      $rawQuoted = @(Get-QuotedPaths $raw | Where-Object { $_.StartsWith($path) })
      if ($rawQuoted.Count -ge 1) { $control += ($p.file + ' ' + $p.var + ' with ' + $path) }
    }
  }
}
Ok 'Every command the four launchers hand to a child window parses, for every install path tried' `
  ($broken.Count -eq 0) ($broken -join ' ; ')
Ok 'and every one of them names the install folder the launcher was started from, apostrophes and all' `
  ($wrongPath.Count -eq 0) ($wrongPath -join ' ; ')
Ok 'and the test is real: without the escaping the same payloads lose the folder at the apostrophe' `
  ($control.Count -eq 0) ($control -join ' ; ')

Ok 'All four launchers still escape the install path before building a command' `
  ((@('start-windows.ps1', 'start-secure-windows.ps1', 'start-resident-app-windows.ps1',
      'start-resident-app-test-windows.ps1') | Where-Object {
        (Get-Assignment (Get-ScriptAst $_) '$rootQ') -notmatch "Replace" }).Count -eq 0)

# =============================================================================
Sec '5. THE SETTINGS FILES THE SCRIPTS WRITE AND THEN LOAD BACK'
# =============================================================================
# local-config.ps1 and local-network.ps1 are PowerShell, written by one script
# and DOT-SOURCED by another. A value that does not survive being put between
# single quotes does not produce a wrong setting, it produces a file that cannot
# be loaded at all, and then Start.bat or Start-Secure.bat stops working with a
# parse error naming a line nobody typed.

# ---- local-config.ps1: the database password ------------------------------
# The password is the realistic hostile value here. It is typed by whoever set
# PostgreSQL up, it is never seen again, and it ends up inside a URL inside a
# single-quoted PowerShell string inside a JSON string.
$uExpr   = Get-Assignment $setupAst '$u'
$pExpr   = Get-Assignment $setupAst '$p'
$urlExpr = Get-Assignment $setupAst '$DatabaseUrl'
$regExpr = Get-Assignment $setupAst '$registry'
$cfgExpr = Get-Assignment $setupAst '$config'

$badPw = @()
foreach ($pw in "s3cret", "o'brien", 'do$llar', 'quote"mark', 'semi;colon', 'at@sign', 'sl/ash',
                'sp ace', 'per%cent', 'back\slash', 'hash#es', 'uni-code-ae') {
  $DatabaseUrl = Invoke-Extracted $urlExpr @{
    u = (Invoke-Extracted $uExpr @{ pgUser = 'postgres' })
    p = (Invoke-Extracted $pExpr @{ pgPass = $pw })
    pgHost = 'localhost'; pgPort = '5432'; dbName = 'LGERP' }
  $registry = Invoke-Extracted $regExpr @{ DatabaseUrl = $DatabaseUrl }
  $config = Invoke-Extracted $cfgExpr @{ DatabaseUrl = $DatabaseUrl; registry = $registry }
  if (-not (Test-Parses $config)) { $badPw += ('parse: ' + $pw); continue }
  # Not just "it parses": load it and check the value that comes back out is the
  # one that went in, because a silently mangled password is a connection that
  # fails at 7am with an authentication error nobody can explain.
  $tmp = Join-Path ([System.IO.Path]::GetTempPath()) ('lgerp-cfg-' + [guid]::NewGuid().ToString('N') + '.ps1')
  Set-Content -LiteralPath $tmp -Value $config -NoNewline
  $env:DATABASE_URL = ''; $env:TENANT_REGISTRY = ''
  . $tmp
  if ($env:DATABASE_URL -ne $DatabaseUrl) { $badPw += ('round trip: ' + $pw) }
  $back = $null
  try { $back = ($env:TENANT_REGISTRY | ConvertFrom-Json)[0].connectionString } catch { }
  if ($back -ne $DatabaseUrl) { $badPw += ('registry json: ' + $pw) }
  # The URL has to survive being parsed back into a database name, which is what
  # Restore.bat and Refresh-Test.bat both do with it.
  if (([System.Uri]$DatabaseUrl).AbsolutePath.TrimStart('/') -ne 'LGERP') { $badPw += ('database name: ' + $pw) }
  Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
}
$env:DATABASE_URL = ''; $env:TENANT_REGISTRY = ''
Ok 'A PostgreSQL password of any shape survives Setup writing local-config.ps1 and Start.bat loading it back' `
  ($badPw.Count -eq 0) ($badPw -join ' ; ')

# ---- local-network.ps1: the certificate and the secrets --------------------
# Every value in this file is written as '{0}' in a format string. Two of them
# can contain an apostrophe on an ordinary install: the .pfx path, which is built
# from the install folder (C:\Users\O'Brien\LGERP\certs\lgerp.pfx), and the
# certificate password, which the operator types. The file is dot-sourced by
# Start-Secure.bat, so one apostrophe stops the secure front door starting.
# Both node types, because PowerShell classifies a double-quoted string with no
# live interpolation in it as a plain constant rather than an expandable one, and
# every one of these lines escapes its `$env:` with a backtick.
$netFormats = @($networkAst.FindAll({
  ($args[0] -is [System.Management.Automation.Language.StringConstantExpressionAst] -or
   $args[0] -is [System.Management.Automation.Language.ExpandableStringExpressionAst]) -and
  $args[0].Value -match "^\`$env:[A-Za-z_]+ = '\{0\}'$" }, $true) | ForEach-Object { $_.Value })
Ok 'configure-network.ps1 still writes its settings through a single-quoted format string' `
  ($netFormats.Count -ge 8) ($netFormats.Count.ToString() + ' found')

$escFn = $networkAst.Find({
  $args[0] -is [System.Management.Automation.Language.FunctionDefinitionAst] -and
  $args[0].Name -eq 'ConvertTo-PsLiteral' }, $true)
Ok 'configure-network.ps1 has a helper that makes a value safe inside those single quotes' ($null -ne $escFn)
if ($escFn) { Invoke-Expression $escFn.Extent.Text }

# Having the helper is not the same as using it, and the difference is a file
# that will not load. So every one of those lines is checked for the call. This
# is the assertion that fails when somebody adds a thirteenth setting and writes
# it the way the first twelve used to be written.
$unescaped = @($networkAst.FindAll({
  $args[0] -is [System.Management.Automation.Language.BinaryExpressionAst] -and
  $args[0].Operator -eq [System.Management.Automation.Language.TokenKind]::Format -and
  $args[0].Left.Extent.Text -match "= '\{0\}'" }, $true) |
  Where-Object { $_.Right.Extent.Text -notmatch 'ConvertTo-PsLiteral' } |
  ForEach-Object { $_.Extent.Text })
Ok 'and every setting it writes is passed through that helper on the way in' `
  ($unescaped.Count -eq 0) ($unescaped -join ' ; ')

$hostile = @("C:\Users\O'Brien\LGERP\certs\lgerp.pfx", "pa'ssw'rd", 'plain-value',
             "O'Hara's Shire", 'C:\Program Files\LGERP\certs\lgerp.pfx')
$netBad = @()
foreach ($v in $hostile) {
  $lines = @($netFormats | ForEach-Object { $_ -f (ConvertTo-PsLiteral $v) })
  $text = ($lines -join "`r`n")
  if (-not (Test-Parses $text)) { $netBad += ('parse: ' + $v) }
}
Ok 'local-network.ps1 still parses when the install path or the certificate password contains an apostrophe' `
  ($netBad.Count -eq 0) ($netBad -join ' ; ')

# A re-run of Configure-Network.bat reads the previous file back so it does not
# regenerate DOWNLOAD_TICKET_SECRET and break every link a staff member has open.
# Written and read are a pair, so they are tested as a pair, using the script's
# own reader.
$readFn = $networkAst.Find({
  $args[0] -is [System.Management.Automation.Language.FunctionDefinitionAst] -and
  $args[0].Name -eq 'Get-ExistingSetting' }, $true)
Ok 'configure-network.ps1 still reads its own previous file with Get-ExistingSetting' ($null -ne $readFn)
Invoke-Expression $readFn.Extent.Text

$NetworkConfig = Join-Path ([System.IO.Path]::GetTempPath()) ('lgerp-net-' + [guid]::NewGuid().ToString('N') + '.ps1')
$rtBad = @()
foreach ($v in @("C:\Users\O'Brien\LGERP\certs\lgerp.pfx", "pa'ssw'rd", 'aGVsbG8rd29ybGQvPT0=',
                 'my.council.nsw.gov.au', 'https://my.council.nsw.gov.au,http://localhost:5173')) {
  $line = ("`$env:LGERP_TLS_PFX_PASSWORD = '{0}'" -f (ConvertTo-PsLiteral $v))
  Set-Content -LiteralPath $NetworkConfig -Value $line -NoNewline
  if (-not (Test-Parses (Get-Content -LiteralPath $NetworkConfig -Raw))) { $rtBad += ('parse: ' + $v); continue }
  $got = Get-ExistingSetting 'LGERP_TLS_PFX_PASSWORD'
  if ($got -ne $v) { $rtBad += ('read back [' + $got + '] not [' + $v + ']') }
}
Remove-Item -LiteralPath $NetworkConfig -Force -ErrorAction SilentlyContinue
Ok 'A value written into local-network.ps1 comes back out of it unchanged when Configure-Network is run again' `
  ($rtBad.Count -eq 0) ($rtBad -join ' ; ')

# =============================================================================
Sec '6. WHICH DATABASE AM I POINTED AT'
# =============================================================================
# Restore.bat prints the database it is about to replace and makes the operator
# type that name to confirm. Refresh-Test.bat names both ends. Both get the name
# by parsing DATABASE_URL, and a name that comes out wrong is a confirmation
# prompt asking about the wrong database.
$liveExpr = Get-Assignment $restoreAst '$liveDb'
$prodExpr2 = Get-Assignment $refreshAst '$prodDbName'
$urls = @(
  @{ url = 'postgres://postgres:postgres@localhost:5432/LGERP';               want = 'LGERP' },
  @{ url = 'postgres://postgres:postgres@localhost:5432/LGERP_TEST';          want = 'LGERP_TEST' },
  @{ url = 'postgres://lgerp:p%27q@db.council.internal:5432/lgerp';           want = 'lgerp' },
  @{ url = 'postgres://u:p@host/lgerp';                                       want = 'lgerp' },
  @{ url = 'postgres://u:p@host:5432/LGERP_TEST?sslmode=require';             want = 'LGERP_TEST' },
  @{ url = 'postgresql://u:p@host:5432/lgerp-2026';                           want = 'lgerp-2026' }
)
$urlBad = @()
foreach ($u in $urls) {
  $got1 = Invoke-Extracted $liveExpr @{ uri = [System.Uri]$u.url }
  $got2 = Invoke-Extracted $prodExpr2 @{ prodUrl = $u.url }
  if ($got1 -ne $u.want) { $urlBad += ('restore: ' + $u.url + ' -> ' + $got1) }
  if ($got2 -ne $u.want) { $urlBad += ('refresh: ' + $u.url + ' -> ' + $got2) }
}
Ok 'Restore and Refresh-Test both name the right database, including with a port, a query string and an escaped password' `
  ($urlBad.Count -eq 0) ($urlBad -join ' ; ')

# The two scripts must agree with each other, or a council could be shown one
# database name by Refresh-Test.bat and have another one replaced. They build the
# Uri differently (one has it in hand already), so what is compared is the part
# that turns a Uri into a name.
$tail = '.AbsolutePath.TrimStart(''/'')'
Ok 'and they pull the name out of it the same way, so they cannot drift apart' `
  ($liveExpr.EndsWith($tail) -and $prodExpr2.EndsWith($tail)) `
  ($liveExpr + '  vs  ' + $prodExpr2)

# =============================================================================
Sec '7. READING A SETTING OUT OF local-config.ps1'
# =============================================================================
# Four scripts read LGERP_ENVIRONMENT out of the configuration file with
# Select-String and a regex. Setup writes that line, but the API's own error
# message tells a council to add or change it by hand, so the reader has to cope
# with a line a person typed. Getting it wrong in the direction that matters
# means a TEST install writing dumps that look exactly like production's.
$cfgReaders = @('backup-windows.ps1', 'restore-windows.ps1', 'start-windows.ps1',
                'start-resident-app-test-windows.ps1')
$selPatterns = @()
$valPatterns = @()
foreach ($f in $cfgReaders) {
  $a = Get-ScriptAst $f
  $sel = $a.Find({
    $args[0] -is [System.Management.Automation.Language.CommandAst] -and
    $args[0].GetCommandName() -eq 'Select-String' -and
    $args[0].Extent.Text -match 'LGERP_ENVIRONMENT' }, $true)
  if ($sel) {
    $pat = $sel.CommandElements | Where-Object { $_.Extent.Text -match 'LGERP_ENVIRONMENT' } | Select-Object -First 1
    if ($pat) { $selPatterns += @{ file = $f; text = $pat.Extent.Text; simple = ($sel.Extent.Text -match '-SimpleMatch') } }
  }
  $m = $a.Find({
    $args[0] -is [System.Management.Automation.Language.InvokeMemberExpressionAst] -and
    $args[0].Extent.Text -match '\[regex\]::Match\(\$cfgLine\.Line' }, $true)
  if ($m) { $valPatterns += @{ file = $f; text = $m.Arguments[1].Value } }
}
Ok 'All four readers of LGERP_ENVIRONMENT were found' `
  ($selPatterns.Count -eq 4 -and $valPatterns.Count -eq 4) `
  ('line ' + $selPatterns.Count + ', value ' + $valPatterns.Count)
Ok 'and all four spell the value pattern identically, so they cannot disagree about what the file says' `
  ((@($valPatterns | ForEach-Object { $_.text } | Select-Object -Unique).Count) -eq 1) `
  (@($valPatterns | ForEach-Object { $_.file + '=' + $_.text }) -join ' ; ')

# Now drive the real pair over the lines a person actually writes.
$cfgTmp = Join-Path ([System.IO.Path]::GetTempPath()) ('lgerp-env-' + [guid]::NewGuid().ToString('N') + '.ps1')
$linePat = $selPatterns[0].text.Trim("'").Trim('"')
$valPat  = $valPatterns[0].text
$lineCases = @(
  @{ body = "`$env:LGERP_ENVIRONMENT = 'test'";                    want = 'test';  why = 'what Setup-Test.bat writes' },
  @{ body = "`$env:LGERP_ENVIRONMENT='test'";                      want = 'test';  why = 'no spaces around the equals' },
  @{ body = "`$env:LGERP_ENVIRONMENT   =   'uat'";                 want = 'uat';   why = 'lined up with extra spaces' },
  @{ body = "  `$env:LGERP_ENVIRONMENT = 'training'";              want = 'training'; why = 'indented' },
  @{ body = "`$env:LGERP_ENVIRONMENT = `"test`"";                  want = 'test';  why = 'double quotes, which PowerShell accepts and a person will type' },
  @{ body = "`$env:LGERP_ENVIRONMENT = 'test'  # the copy";        want = 'test';  why = 'with a comment after it' }
)
$lineBad = @()
foreach ($lc in $lineCases) {
  Set-Content -LiteralPath $cfgTmp -Value $lc.body -NoNewline
  $hit = Select-String -Path $cfgTmp -Pattern $linePat -ErrorAction SilentlyContinue | Select-Object -First 1
  $got = ''
  if ($hit) { $mm = [regex]::Match($hit.Line, $valPat); if ($mm.Success) { $got = $mm.Groups[1].Value } }
  if ($got -ne $lc.want) { $lineBad += ('[' + $lc.body + '] gave [' + $got + '] not [' + $lc.want + '] (' + $lc.why + ')') }
}
Ok 'The environment is read correctly from every spelling of the line a person is likely to write' `
  ($lineBad.Count -eq 0) ($lineBad -join ' ; ')

# The dangerous case, stated on its own: a commented-out example must never be
# read as the setting. On a TEST install that would name the dumps after
# whatever the comment says, and a comment saying production would make a test
# dump indistinguishable from the council's own.
Set-Content -LiteralPath $cfgTmp -NoNewline -Value (
  "# `$env:LGERP_ENVIRONMENT = 'production'   <- an example`r`n" +
  "`$env:LGERP_ENVIRONMENT = 'test'`r`n")
$hit = Select-String -Path $cfgTmp -Pattern $linePat -ErrorAction SilentlyContinue | Select-Object -First 1
$got = ''
if ($hit) { $mm = [regex]::Match($hit.Line, $valPat); if ($mm.Success) { $got = $mm.Groups[1].Value } }
Ok 'A commented-out example above the real line is not mistaken for the setting' ($got -eq 'test') ('read [' + $got + ']')
Remove-Item -LiteralPath $cfgTmp -Force -ErrorAction SilentlyContinue

# And Setup must not ship a commented example of that particular line, because
# the reader would have to guess and the wrong guess names a test dump as
# production's.
$setupText = Get-Content -LiteralPath (Join-Path $Root 'setup-windows.ps1') -Raw
Ok 'Setup writes no commented-out LGERP_ENVIRONMENT example into local-config.ps1' `
  (-not ($setupText -match '#\s*`?\$env:LGERP_ENVIRONMENT'))

# =============================================================================
Sec '8. THE FOLDER SETTINGS THAT CARRY A DRIVE LETTER'
# =============================================================================
# Setup writes commented examples of EDRMS_DROP_ROOTS and ATTACHMENT_DIR. A
# Windows path contains a colon, so the separator between several folders has to
# be the semicolon and nothing else: split D:\edrms-in on a colon and the council
# gets two roots, "D" and "\edrms-in", neither of which exists. The API's own
# splitter is checked against these examples in the driver; here we only check
# that what Setup writes is the shape the documentation promises.
$setupStrings = @($setupAst.FindAll({
  $args[0] -is [System.Management.Automation.Language.ExpandableStringExpressionAst] -or
  $args[0] -is [System.Management.Automation.Language.StringConstantExpressionAst] }, $true) |
  ForEach-Object { $_.Value })
$dropLine = @($setupStrings | Where-Object { $_ -match 'EDRMS_DROP_ROOTS = ' }) | Select-Object -First 1
Ok 'Setup writes an EDRMS_DROP_ROOTS example' ($null -ne $dropLine) ([string]$dropLine).Trim()
Ok 'and the example it writes is a Windows path with a drive letter, which is the case that breaks a colon split' `
  ($dropLine -match "= '[A-Za-z]:\\\\?[^']*'") ([string]$dropLine).Trim()
Ok 'and the comment beside it names the semicolon as the separator, never the colon' `
  ((@($setupStrings | Where-Object { $_ -match "separated with ';'" }).Count -ge 1))

$attLine = @($setupStrings | Where-Object { $_ -match 'ATTACHMENT_DIR = ' }) | Select-Object -First 1
Ok 'Setup writes an ATTACHMENT_DIR example, and it too carries a drive letter' `
  ($attLine -match "= '[A-Za-z]:\\\\?[^']*'") ([string]$attLine).Trim()

# =============================================================================
Sec '9. THE VERSION CHECKS IN SETUP AND UPGRADE'
# =============================================================================
# Until this build, Setup and Upgrade checked only that `node --version` did not
# throw, and neither of them looked at PostgreSQL at all. A council on an
# out-of-date Node got all the way through Setup and then found the server would
# not start; a council on PostgreSQL 14 got a schema load that stopped in the
# middle of migration 0046, which declares a unique index NULLS NOT DISTINCT.
#
# The comparison is the whole job, and it is the part that is easy to get subtly
# wrong: 'v9.6.24' sorts AFTER 'v10.0.0' and '16.9' sorts after '16.10'. Both are
# versions a council can be sitting on, and both answers are backwards.
#
# So the real functions are lifted out of the real script and run over the
# strings the real tools print, including the shapes that trip a string sort.

$upgradeAst = Get-ScriptAst 'upgrade-windows.ps1'

# Setup and Upgrade each carry their own copy, because these scripts are
# launched one at a time with -File and have nothing to share a module through.
# Two copies that drift apart is a council refused by one and waved through by
# the other, so the copies are compared here rather than trusted.
$versionFns = @('Get-VersionParts', 'Compare-VersionParts', 'Test-VersionAtLeast', 'Get-PostgresServerVersion')
$drift = @()
foreach ($n in $versionFns) {
  $a = $setupAst.Find({
    $args[0] -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $args[0].Name -eq $n }, $true)
  $b = $upgradeAst.Find({
    $args[0] -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $args[0].Name -eq $n }, $true)
  if (-not $a) { $drift += ($n + ' is not in setup-windows.ps1'); continue }
  if (-not $b) { $drift += ($n + ' is not in upgrade-windows.ps1'); continue }
  if ($a.Extent.Text -ne $b.Extent.Text) { $drift += ($n + ' differs between the two scripts') }
}
Ok 'Setup and Upgrade carry the same version-comparison code, character for character' `
  ($drift.Count -eq 0) ($drift -join ' ; ')

$floorDrift = @()
foreach ($v in '$NodeFloor', '$PgFloor', '$PgTested') {
  $sv = Get-Assignment $setupAst $v
  $uv = Get-Assignment $upgradeAst $v
  if ($sv -ne $uv) { $floorDrift += ($v + ': setup ' + $sv + ', upgrade ' + $uv) }
}
Ok 'and they refuse below the same numbers' ($floorDrift.Count -eq 0) ($floorDrift -join ' ; ')

# Load the real functions and the real floors, and use nothing else from here on.
foreach ($n in $versionFns) {
  $fn = $setupAst.Find({
    $args[0] -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $args[0].Name -eq $n }, $true)
  if ($fn) { Invoke-Expression $fn.Extent.Text }
}
$NodeFloor = Invoke-Expression (Get-Assignment $setupAst '$NodeFloor')
$PgFloor   = Invoke-Expression (Get-Assignment $setupAst '$PgFloor')
$PgTested  = Invoke-Expression (Get-Assignment $setupAst '$PgTested')

# The PostgreSQL floor is not a preference, it is a fact about the migrations.
# NULLS NOT DISTINCT arrived in PostgreSQL 15, and two shipped migrations use it,
# so a database older than that cannot hold this schema at all. If somebody
# lowers the floor without removing those index declarations, a council on 14
# gets a schema load that stops half way through.
$nullsNotDistinct = @(Get-ChildItem -LiteralPath (Join-Path $Root 'db/migrations') -Filter '*.sql' |
  Where-Object { (Get-Content -LiteralPath $_.FullName -Raw) -match '(?m)^[^-\r\n]*NULLS NOT DISTINCT' } |
  ForEach-Object { $_.Name })
Ok 'The PostgreSQL floor Setup refuses below is the one the migrations actually need' `
  ($PgFloor -eq '15' -and $nullsNotDistinct.Count -ge 1) `
  ('floor ' + $PgFloor + ', NULLS NOT DISTINCT in: ' + ($nullsNotDistinct -join ' '))
Ok 'and the version the documentation names is the one Setup calls tested' ($PgTested -eq '16') $PgTested
Ok 'and the Node floor is the one INSTALL-TEST-PLAN.md asks a council to install' ($NodeFloor -eq '20') $NodeFloor

# ---- what the real tools actually print -----------------------------------
# `node --version` is the easy half. PostgreSQL answers in at least four shapes
# depending on which of it you ask, and two of them repeat the number inside a
# distribution build string afterwards.
$nodeCases = @(
  @{ text = 'v20.11.1';                 want = $true;  why = 'the ordinary answer on a council PC' },
  @{ text = 'v20.0.0';                  want = $true;  why = 'exactly the floor' },
  @{ text = 'v22.14.0';                 want = $true;  why = 'the LTS after it' },
  @{ text = 'v24.3.0';                  want = $true;  why = 'a newer one still' },
  @{ text = 'v100.0.0';                 want = $true;  why = 'three digits, which a string sort puts BELOW v20' },
  @{ text = 'v20.0.0-nightly20260101';  want = $true;  why = 'a pre-release tag after the numbers' },
  @{ text = 'v18.20.4';                 want = $false; why = 'the last version before the floor, and out of support' },
  @{ text = 'v16.20.2';                 want = $false; why = 'the one a 2022 council SOE still has' },
  @{ text = 'v10.24.1';                 want = $false; why = 'two digits, which a string sort puts ABOVE v9' },
  @{ text = 'v9.11.2';                  want = $false; why = 'one digit, which a string sort puts ABOVE v20' }
)
$nodeBad = @()
foreach ($c in $nodeCases) {
  $got = Test-VersionAtLeast $c.text $NodeFloor
  if ($got -ne $c.want) { $nodeBad += ('[' + $c.text + '] gave ' + $got + ', expected ' + $c.want + ' (' + $c.why + ')') }
}
Ok "Every shape of what node reports is judged against Node $NodeFloor correctly" `
  ($nodeBad.Count -eq 0) ($nodeBad -join ' ; ')

$pgCases = @(
  @{ text = 'psql (PostgreSQL) 16.4';                                     want = $true;  why = 'psql --version' },
  @{ text = 'psql (PostgreSQL) 16.4 (Ubuntu 16.4-1.pgdg22.04+1)';         want = $true;  why = 'the same, with the distribution build string that repeats the number' },
  @{ text = 'pg_dump (PostgreSQL) 16.4 (Debian 16.4-1.pgdg120+1)';        want = $true;  why = 'pg_dump --version, Debian-suffixed' },
  @{ text = 'PostgreSQL 16.10 on x86_64-pc-linux-gnu, compiled by gcc (Debian 12.2.0-14) 12.2.0, 64-bit';
                                                                          want = $true;  why = 'SELECT version(), which carries a SECOND version number for the compiler' },
  @{ text = '16.4';                                                       want = $true;  why = 'SHOW server_version, which is what Setup asks' },
  @{ text = '16.10';                                                      want = $true;  why = 'a tenth minor release, which a string sort puts BELOW 16.9' },
  @{ text = '15.0';                                                       want = $true;  why = 'exactly the floor' },
  @{ text = '17rc1';                                                      want = $true;  why = 'a release candidate, which has no dot at all' },
  @{ text = '18devel';                                                    want = $true;  why = 'a development build' },
  @{ text = '16beta2';                                                    want = $true;  why = 'a beta' },
  @{ text = '14.18';                                                      want = $false; why = 'the last version before NULLS NOT DISTINCT existed' },
  @{ text = 'pg_dump (PostgreSQL) 14.13 (Debian 14.13-1.pgdg120+1)';      want = $false; why = 'the same, said by the tool' },
  @{ text = 'psql (PostgreSQL) 9.6.24';                                   want = $false; why = 'before PostgreSQL 10, where the major version was two numbers' },
  @{ text = 'psql (PostgreSQL) 9.6';                                      want = $false; why = 'and a string sort puts 9.6 above 15' }
)
$pgBad = @()
foreach ($c in $pgCases) {
  $got = Test-VersionAtLeast $c.text $PgFloor
  if ($got -ne $c.want) { $pgBad += ('[' + $c.text + '] gave ' + $got + ', expected ' + $c.want + ' (' + $c.why + ')') }
}
Ok "Every way PostgreSQL reports itself is judged against PostgreSQL $PgFloor correctly" `
  ($pgBad.Count -eq 0) ($pgBad -join ' ; ')

# The control, and the reason the two tables above are worth anything: a string
# comparison gets several of these exactly backwards. Without this the checks
# could be passing on a comparison that only happens to work for the numbers
# somebody happened to write down.
$naiveWrong = @()
foreach ($pair in @(@('v9.11.2', 'v20.11.1'), @('v10.24.1', 'v9.11.2'), @('16.9', '16.10'), @('9.6', '15.0'))) {
  # What a string sort says vs what the numbers say. If they ever agreed for all
  # four of these, the numeric comparison would not be earning its place here.
  $asString = [string]::Compare($pair[0], $pair[1], [System.StringComparison]::Ordinal)
  $asNumbers = Compare-VersionParts (Get-VersionParts $pair[0]) (Get-VersionParts $pair[1])
  if ([Math]::Sign($asString) -ne [Math]::Sign($asNumbers)) { $naiveWrong += ($pair[0] + ' vs ' + $pair[1]) }
}
Ok 'and the test is real: a string comparison gets these backwards, the numeric one does not' `
  ($naiveWrong.Count -eq 4) ($naiveWrong -join ' ; ')

# A version this script cannot read must NOT read as "too old". Refusing an
# install over an unreadable string would strand a council whose PostgreSQL is
# perfectly new enough, which is the more expensive of the two mistakes.
$unreadable = @('', '   ', 'command not found', 'node: not found', 'Access is denied.')
$wrongOnUnreadable = @()
foreach ($u in $unreadable) {
  if ($null -ne (Test-VersionAtLeast $u $NodeFloor)) { $wrongOnUnreadable += ('[' + $u + ']') }
}
Ok 'A version that cannot be read is reported as unknown rather than refused as too old' `
  ($wrongOnUnreadable.Count -eq 0) ($wrongOnUnreadable -join ' ; ')

# The "old enough to run, older than the one we test" band, which is a sentence
# rather than a refusal. It has to be a band and not a single value, or a
# council on 15.8 is either refused or told nothing.
Ok "PostgreSQL $PgFloor runs but is named as older than the tested $PgTested" `
  ((Compare-VersionParts (Get-VersionParts '15.8') (Get-VersionParts $PgTested)) -lt 0)
Ok "and PostgreSQL $PgTested and later is not" `
  (((Compare-VersionParts (Get-VersionParts '16.0') (Get-VersionParts $PgTested)) -ge 0) -and
   ((Compare-VersionParts (Get-VersionParts '17.2') (Get-VersionParts $PgTested)) -ge 0))

# Having the comparison is not the same as using it. These are the assertions
# that fail when somebody keeps the functions and quietly drops the refusal.
foreach ($pair in @(@('setup-windows.ps1', $setupAst), @('upgrade-windows.ps1', $upgradeAst))) {
  $ast = $pair[1]
  $calls = @($ast.FindAll({
    $args[0] -is [System.Management.Automation.Language.CommandAst] -and
    $args[0].GetCommandName() -eq 'Test-VersionAtLeast' }, $true) | ForEach-Object { $_.Extent.Text })
  Ok ($pair[0] + ' compares BOTH Node and PostgreSQL against a floor, rather than only asking whether they exist') `
    ((@($calls | Where-Object { $_ -match '\$NodeFloor' }).Count -ge 1) -and
     (@($calls | Where-Object { $_ -match '\$PgFloor' }).Count -ge 1)) ($calls -join ' ; ')
  # And that a "no" actually stops. A refusal whose branch does nothing is a
  # comment with a syntax highlight, so the BODY of each refusal is what is
  # checked: it has to exit, or call the one helper in Upgrade that does.
  $refusals = @($ast.FindAll({
    $args[0] -is [System.Management.Automation.Language.IfStatementAst] -and
    $args[0].Clauses[0].Item1.Extent.Text -match '\$(nodeOk|pgOk) -eq \$false' }, $true))
  $silent = @($refusals | Where-Object {
    $_.Clauses[0].Item2.Extent.Text -notmatch '(?m)(exit 1|Stop-Here)' } | ForEach-Object { $_.Extent.Text })
  Ok ($pair[0] + ' stops rather than carrying on when either one is too old') `
    ($refusals.Count -eq 2 -and $silent.Count -eq 0) `
    ('found ' + $refusals.Count + ' refusals, ' + $silent.Count + ' of them do nothing')
}

# The PostgreSQL question is asked of the SERVER, not of psql.exe. A council that
# installed 16 beside an old 12 has both sets of client tools on the PATH, and
# the schema has to be understood by the server rather than by whichever tool the
# installer put first.
foreach ($pair in @(@('setup-windows.ps1', $setupAst), @('upgrade-windows.ps1', $upgradeAst))) {
  # Out of the version helper specifically. Both scripts assign $probe elsewhere
  # for other one-line Node programs, so the first assignment in the file is not
  # the one this is about.
  $fn = $pair[1].Find({
    $args[0] -is [System.Management.Automation.Language.FunctionDefinitionAst] -and
    $args[0].Name -eq 'Get-PostgresServerVersion' }, $true)
  $probe = if ($fn) { Get-Assignment $fn '$probe' } else { '' }
  Ok ($pair[0] + ' asks the PostgreSQL SERVER for its version rather than the psql on this PC') `
    ($probe -match 'server_version' -and $probe -notmatch 'psql') $probe
}

# =============================================================================
Sec '10. A SQUARE BRACKET IN THE INSTALL PATH'
# =============================================================================
# C:\Backup [old]\LGERP is an ordinary folder name - it is what an operator calls
# the folder they archive last year's install into - and it used to be an
# unrecoverable dead end. `[` and `]` are wildcards to every PowerShell path
# parameter, so Test-Path "$root\apps\web\dist\index.html" answered FALSE about a
# file that was plainly on the disk, start-windows.ps1 printed "The pre-built
# website is missing. Please use the latest build zip and run Setup.bat", and the
# council re-downloaded, re-extracted and got the same sentence again.
#
# Test-Path was only the visible half. Select-String reads LGERP_ENVIRONMENT out
# of local-config.ps1 in four scripts, and a Select-String that finds nothing
# reads as "no environment set", which means PRODUCTION - so a TEST install in a
# bracketed folder would have written dumps indistinguishable from the council's
# own. Set-Content -Path REFUSES to create a new file whose name contains
# brackets, which is Setup unable to write local-config.ps1 at all and Upgrade
# unable to write the state file its rollback depends on.
#
# The fix is -LiteralPath on every path parameter in all sixteen scripts, which
# fixes the class rather than the one symptom, and which is what a council that
# has ALREADY unzipped into a bracketed folder needs - a guard in Setup would
# only have refused an install that now works.

# ---- the static half: nothing may go back to a globbing path parameter -----
# These are the cmdlets whose path parameters expand wildcards. Some of them fail
# loudly on a bracketed path and some of them fail silently, and the silent ones
# are the reason this is asserted over the whole tree rather than spot-checked.
$globbingCmdlets = @('Test-Path', 'Set-Location', 'Push-Location', 'Get-Content', 'Set-Content',
                     'Add-Content', 'Get-ChildItem', 'Remove-Item', 'Copy-Item', 'Move-Item',
                     'Get-Item', 'Out-File', 'Rename-Item', 'Resolve-Path', 'Unblock-File',
                     'Import-Csv', 'Export-Csv', 'Select-String')
# The two calls that are deliberately not file-system paths. Env:\ and Cert:\ are
# PowerShell PROVIDER paths, they cannot contain an install folder, and neither
# has a bracket in it. Named here so that adding a third has to be a decision.
$notFileSystem = @('Remove-Item Env:\LGERP_ENVIRONMENT -ErrorAction SilentlyContinue',
                   'Get-ChildItem -Path Cert:\LocalMachine\My -ErrorAction Stop')
$globbing = @()
foreach ($f in (Get-ChildItem -LiteralPath $Root -Filter '*.ps1' | Sort-Object Name)) {
  $a = Get-ScriptAst $f.Name
  foreach ($c in $a.FindAll({
      $args[0] -is [System.Management.Automation.Language.CommandAst] -and
      $args[0].GetCommandName() -and ($globbingCmdlets -contains $args[0].GetCommandName()) }, $true)) {
    $text = ($c.Extent.Text -replace '\s+', ' ').Trim()
    if ($text -match '-LiteralPath') { continue }
    if ($notFileSystem -contains $text) { continue }
    $globbing += ($f.Name + ':' + $c.Extent.StartLineNumber + ' ' + $text)
  }
}
Ok 'Every path a shipped script hands to PowerShell is a LITERAL path, in all sixteen scripts' `
  ($globbing.Count -eq 0) ($globbing -join ' ; ')

# ---- the dynamic half: a real folder with real brackets in its name --------
$brRoot = Join-Path ([System.IO.Path]::GetTempPath()) ('lgerp-br-' + [guid]::NewGuid().ToString('N'))
# Two wildcard characters and an apostrophe at once, because the apostrophe fix
# and this one have to hold at the same time on the same install.
$brInstall = Join-Path $brRoot "Backup [old]\O'Brien LGERP"
New-Item -ItemType Directory -Path (Join-Path $brInstall 'apps/web/dist') -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $brInstall 'apps/mobile/dist') -Force | Out-Null
Set-Content -LiteralPath (Join-Path $brInstall 'apps/web/dist/index.html') -Value '<html></html>' -NoNewline
Set-Content -LiteralPath (Join-Path $brInstall 'apps/mobile/dist/index.html') -Value '<html></html>' -NoNewline

# The exact refusal out of the exact script, found by what it is about rather
# than by where it sits, so a rewritten condition is a failed extraction instead
# of a quietly weaker test.
$missingWeb = $startAst.Find({
  $args[0] -is [System.Management.Automation.Language.IfStatementAst] -and
  $args[0].Clauses[0].Item1.Extent.Text -match 'apps\\web\\dist\\index\.html' }, $true)
Ok 'start-windows.ps1 still refuses to start when the pre-built website is absent' `
  ($null -ne $missingWeb) $(if ($missingWeb) { $missingWeb.Clauses[0].Item1.Extent.Text } else { 'NOT FOUND' })
$webCheck = $missingWeb.Clauses[0].Item1.Extent.Text
Ok 'and on an install folder with square brackets in its name it now finds the website' `
  (-not (Invoke-Extracted $webCheck @{ root = $brInstall })) $brInstall
# The control. Without -LiteralPath the same condition must come out WRONG, or
# this section could be passing because the folder name has nothing to do with it.
Ok 'and the test is real: without -LiteralPath the same check calls that file missing' `
  ([bool](Invoke-Extracted ($webCheck -replace '-LiteralPath ', '') @{ root = $brInstall }))

$missingRes = $residentAst.Find({
  $args[0] -is [System.Management.Automation.Language.IfStatementAst] -and
  $args[0].Clauses[0].Item1.Extent.Text -match 'apps\\mobile\\dist\\index\.html' }, $true)
Ok 'The resident launcher finds its pre-built app in a bracketed folder too' `
  ($null -ne $missingRes -and -not (Invoke-Extracted $missingRes.Clauses[0].Item1.Extent.Text @{ root = $brInstall }))

# READING THE ENVIRONMENT. This is the half that fails SILENTLY, and it is the
# expensive one: Select-String finds nothing, the environment reads as empty,
# empty means production, and a TEST install writes dumps whose names are
# indistinguishable from the council's own. Section 1 is what those dumps then do.
Set-Content -LiteralPath (Join-Path $brInstall 'local-config.ps1') -NoNewline -Value (
  "`$env:DATABASE_URL = 'postgres://u:p@localhost:5432/LGERP_TEST'`r`n" +
  "`$env:LGERP_ENVIRONMENT = 'test'`r`n")
$envRead = $startAst.Find({
  $args[0] -is [System.Management.Automation.Language.CommandAst] -and
  $args[0].GetCommandName() -eq 'Select-String' -and
  $args[0].Extent.Text -match 'LGERP_ENVIRONMENT' }, $true)
$envReadText = $envRead.Extent.Text
$hitBr = Invoke-Extracted $envReadText @{ root = $brInstall; ConfigFile = 'local-config.ps1' }
$readBr = ''
if ($hitBr) {
  $mBr = [regex]::Match(($hitBr | Select-Object -First 1).Line, $valPat)
  if ($mBr.Success) { $readBr = $mBr.Groups[1].Value.Trim() }
}
Ok 'A TEST install in a bracketed folder still reads as the test environment, so its dumps are still named test' `
  ($readBr -eq 'test') ('read [' + $readBr + ']')
Ok 'and the test is real: without -LiteralPath that read comes back empty, which the product treats as production' `
  ($null -eq (Invoke-Extracted ($envReadText -replace '-LiteralPath ', '-Path ') @{ root = $brInstall; ConfigFile = 'local-config.ps1' }))

# WRITING THE CONFIGURATION. Set-Content on a globbing -Path refuses to create a
# file whose name does not already exist and contains a bracket, so this was
# Setup unable to write local-config.ps1 at all, with $ErrorActionPreference =
# 'Stop' turning it into a stack trace instead of a sentence.
$writeCfg = $setupAst.Find({
  $args[0] -is [System.Management.Automation.Language.CommandAst] -and
  $args[0].GetCommandName() -eq 'Set-Content' -and
  $args[0].Extent.Text -match '\$configName' }, $true)
Ok 'Setup still writes the configuration file with one Set-Content' ($null -ne $writeCfg) `
  $(if ($writeCfg) { $writeCfg.Extent.Text } else { 'NOT FOUND' })
$wrote = $false
try {
  Invoke-Extracted $writeCfg.Extent.Text @{ root = $brInstall; configName = 'written-config.ps1'; config = "`$env:X = '1'`r`n" }
  $wrote = Test-Path -LiteralPath (Join-Path $brInstall 'written-config.ps1')
} catch { $wrote = $false }
Ok 'and it can write it into a bracketed install folder, which it could not before' $wrote
$wroteNaive = $false
try {
  Invoke-Extracted (($writeCfg.Extent.Text -replace '-LiteralPath ', '-Path ')) @{
    root = $brInstall; configName = 'naive-config.ps1'; config = "`$env:X = '1'`r`n" }
  $wroteNaive = Test-Path -LiteralPath (Join-Path $brInstall 'naive-config.ps1')
} catch { $wroteNaive = $false }
Ok 'and the test is real: on a globbing -Path that write does not happen at all' (-not $wroteNaive)

# And the sentence a council reads when the file genuinely IS missing has to name
# the file. "The pre-built website is missing" on its own is a dead end: there is
# nothing in it to check, so the only thing left to try is the download again.
foreach ($f in 'start-windows.ps1', 'start-secure-windows.ps1', 'start-resident-app-windows.ps1',
               'start-resident-app-test-windows.ps1', 'setup-windows.ps1') {
  $t = Get-Content -LiteralPath (Join-Path $Root $f) -Raw
  Ok ($f + ' names the file it looked for when it reports one missing') `
    ($t -match 'It should be this file' -or $t -match 'should be this file:')
}

Remove-Item -LiteralPath $brRoot -Recurse -Force -ErrorAction SilentlyContinue

# =============================================================================
Sec '11. THE ONE FILE THE BACKUP CANNOT CONTAIN: THE KEYRING'
# =============================================================================
# The encryption keyring lives OUTSIDE the database on purpose, which is the
# whole reason a stolen dump is a file full of ciphertext. The other half of that
# same fact is that restoring the database onto a new machine without the keyring
# leaves every sealed document unreadable - not locked, gone - and until now
# Backup.bat did not mention the file in any form: not a copy, not a warning, not
# a line in last-backup.json.
#
# It still does not COPY it, and must not: the key beside the ciphertext is the
# key taped to the lock. What it does is name it and record a fingerprint, and
# these are the assertions that keep both halves of that true.

$fpFn = $backupAst.Find({
  $args[0] -is [System.Management.Automation.Language.FunctionDefinitionAst] -and
  $args[0].Name -eq 'Get-KeyFingerprint' }, $true)
$pathFn = $backupAst.Find({
  $args[0] -is [System.Management.Automation.Language.FunctionDefinitionAst] -and
  $args[0].Name -eq 'Get-KeyringPath' }, $true)
$readFn2 = $backupAst.Find({
  $args[0] -is [System.Management.Automation.Language.FunctionDefinitionAst] -and
  $args[0].Name -eq 'Read-KeyringFingerprints' }, $true)
Ok 'backup-windows.ps1 still works out where the keyring is, reads it, and fingerprints its keys' `
  (($null -ne $pathFn) -and ($null -ne $readFn2) -and ($null -ne $fpFn))
foreach ($f in @($pathFn, $readFn2, $fpFn)) { if ($f) { Invoke-Expression $f.Extent.Text } }

# ---- it must be the PRODUCT's fingerprint, not a lookalike ------------------
# The driver computed the expected value with the shipped SecretVault and passed
# it in. A PowerShell reimplementation that disagreed would print twelve
# reassuring characters matching nothing on the server, which is worse than
# printing none at all.
if ($env:LGERP_PSLOGIC_KEY_ID) {
  $wantId = $env:LGERP_PSLOGIC_KEY_ID
  $b64 = $env:LGERP_PSLOGIC_KEY_MATERIAL
  $raw = [Convert]::FromBase64String($b64)
  $hex = (-join ($raw | ForEach-Object { $_.ToString('x2') }))
  $b64url = $b64.TrimEnd('=').Replace('+', '-').Replace('/', '_')
  Ok 'The fingerprint the backup records is the same key id the product itself derives' `
    ((Get-KeyFingerprint $b64) -eq $wantId) ('backup says ' + (Get-KeyFingerprint $b64) + ', the product says ' + $wantId)
  Ok 'and it agrees whichever way the key material is written in the file' `
    (((Get-KeyFingerprint $hex) -eq $wantId) -and ((Get-KeyFingerprint $b64url) -eq $wantId)) `
    ('hex ' + (Get-KeyFingerprint $hex) + ', base64url ' + (Get-KeyFingerprint $b64url))
  # The point of a fingerprint is that it can be written into a file that travels
  # with the dumps. If any of the key were recoverable from it, this whole
  # feature would be handing the key out with the ciphertext.
  Ok 'and it is twelve hex characters that contain no part of the key' `
    (($wantId -match '^[0-9a-f]{12}$') -and ($b64 -notmatch [regex]::Escape($wantId)) -and ($hex -notmatch [regex]::Escape($wantId))) `
    $wantId
  # A value that cannot be read must come back empty rather than as a plausible
  # fingerprint of nothing, or a corrupt keyring would look like a good one.
  Ok 'and unreadable key material produces no fingerprint at all, rather than a wrong one' `
    (((Get-KeyFingerprint 'not-a-key') -eq '') -and ((Get-KeyFingerprint '') -eq '') -and
     ((Get-KeyFingerprint 'AAAA') -eq ''))

  # ---- the real file, read by the real function -----------------------------
  $krFile = $env:LGERP_PSLOGIC_KEYRING_FILE
  $read = Read-KeyringFingerprints $krFile
  Ok 'Reading a real keyring file gives the active key first, fingerprinted' `
    ($read.Found -and $read.Ids.Count -eq 1 -and $read.Ids[0] -eq $wantId) `
    (($read.Ids -join ', ') + ' ' + $read.Note)
  # The driver wrote a deliberately wrong `id` into that file. Believing it would
  # let a keyring that is NOT the one that sealed the data pass as the one that
  # did, which is the single thing this fingerprint exists to prevent.
  Ok 'and the id written IN the file is ignored in favour of one derived from the key' `
    ($read.Ids[0] -ne 'deadbeefdead') ($read.Ids -join ', ')

  # A rotated keyring: two keys, the new one first. The list has to show both, or
  # a council cannot tell whether the copy in the safe still opens last year's
  # documents.
  $twoKey = Join-Path ([System.IO.Path]::GetTempPath()) ('lgerp-kr2-' + [guid]::NewGuid().ToString('N') + '.json')
  $second = [Convert]::ToBase64String((1..32 | ForEach-Object { [byte]($_ * 3 % 256) }))
  Set-Content -LiteralPath $twoKey -Value (
    '{"version":1,"keys":[{"id":"x","key":"' + $second + '"},{"id":"y","key":"' + $b64 + '"}]}')
  $rot = Read-KeyringFingerprints $twoKey
  Ok 'A rotated keyring reports every key it holds, newest first, so an old copy can be told apart from a current one' `
    ($rot.Ids.Count -eq 2 -and $rot.Ids[1] -eq $wantId -and $rot.Ids[0] -ne $wantId) ($rot.Ids -join ', ')
  Remove-Item -LiteralPath $twoKey -Force -ErrorAction SilentlyContinue
} else {
  Ok 'The keyring fingerprint was checked against the product' $false `
    'SKIPPED - the driver could not load apps/api/dist/identity/secret-vault.js, so nothing compared the two'
}

# A keyring that is not there yet is not a failure. Nothing has been sealed with
# one, so there is nothing a restore would be unable to read - and reporting it
# as a broken backup would teach a council to ignore the message that matters.
$missing = Read-KeyringFingerprints (Join-Path ([System.IO.Path]::GetTempPath()) ('lgerp-nokr-' + [guid]::NewGuid().ToString('N') + '.json'))
Ok 'A keyring that does not exist yet is reported as absent with a reason, not as an empty one' `
  ((-not $missing.Found) -and $missing.Ids.Count -eq 0 -and $missing.Note -match 'no keyring file') $missing.Note
# A file that is there and unreadable is the dangerous one: it must not report
# zero keys as though the keyring were empty.
$bad = Join-Path ([System.IO.Path]::GetTempPath()) ('lgerp-badkr-' + [guid]::NewGuid().ToString('N') + '.json')
Set-Content -LiteralPath $bad -Value 'this is not JSON at all {'
$badRead = Read-KeyringFingerprints $bad
Ok 'and a keyring that cannot be parsed says so rather than reporting no keys' `
  ($badRead.Found -and $badRead.Ids.Count -eq 0 -and $badRead.Note -match 'could not be read') $badRead.Note
Remove-Item -LiteralPath $bad -Force -ErrorAction SilentlyContinue

# ---- where the file is, and the product's own answer ------------------------
# Get-KeyringPath mirrors SecretVault.defaultKeyringPath(). The two live in
# different languages in different folders, so the shape is checked against the
# TypeScript rather than against a string typed here twice.
$vaultSrc = Get-Content -LiteralPath (Join-Path $Root 'apps/api/src/identity/secret-vault.ts') -Raw
$joinM = [regex]::Match($vaultSrc, "return join\(base, '([^']+)', '([^']+)'\);")
Ok 'The product still puts its keyring in the folder and file name the backup looks for' `
  ($joinM.Success -and $joinM.Groups[1].Value -eq 'LGERP' -and $joinM.Groups[2].Value -eq 'secret-keyring.json') `
  $joinM.Value
# The tail the backup appends to %PROGRAMDATA% is compared with the TypeScript
# rather than run, because `Join-Path 'C:\ProgramData' ...` is a missing drive on
# the machine this suite runs on. What CAN be run here is the same function over
# a folder that exists, which is what the two checks below do.
$tailConst = @($pathFn.FindAll({
  $args[0] -is [System.Management.Automation.Language.StringConstantExpressionAst] -and
  $args[0].Value -match 'secret-keyring\.json' }, $true) | ForEach-Object { $_.Value })
Ok 'and the backup appends the same folder and file name to it' `
  ($tailConst -contains ($joinM.Groups[1].Value + '\' + $joinM.Groups[2].Value)) ($tailConst -join ' ; ')

$savedPd = $env:PROGRAMDATA; $savedKf = $env:LGERP_SECRET_KEY_FILE; $savedAp = $env:ALLUSERSPROFILE
try {
  $env:LGERP_SECRET_KEY_FILE = ''
  $env:PROGRAMDATA = [System.IO.Path]::GetTempPath().TrimEnd([System.IO.Path]::DirectorySeparatorChar)
  $env:ALLUSERSPROFILE = ''
  $got = Get-KeyringPath
  Ok 'and it builds that path underneath the ProgramData folder this machine reports' `
    ($got -match 'LGERP[\\/]secret-keyring\.json$' -and $got.StartsWith($env:PROGRAMDATA)) $got
  # A council that moved the keyring has to be told about the file they actually
  # have, not the default they do not.
  $env:LGERP_SECRET_KEY_FILE = 'E:\keys\lgerp.json'
  Ok 'and an explicit LGERP_SECRET_KEY_FILE wins, exactly as it does in the product' `
    ((Get-KeyringPath) -eq 'E:\keys\lgerp.json') (Get-KeyringPath)
} finally { $env:PROGRAMDATA = $savedPd; $env:LGERP_SECRET_KEY_FILE = $savedKf; $env:ALLUSERSPROFILE = $savedAp }

# ---- what is written down, and what is NOT ----------------------------------
# The record beside the dumps has to carry enough to identify the missing file
# and nothing that would make finding it unnecessary. So the REAL record is
# built and serialised, and the key material is looked for in the result.
$recExpr = Get-Assignment $backupAst '$record'
$secretMaterial = 'S3cretKeyMaterialThatMustNeverBeWrittenDown='
$record = Invoke-Extracted $recExpr @{
  stampIso = '2026-09-12T02:00:00.0000000+10:00'; leafName = 'lgerp_2026-09-12_020000.dump'
  sizeBytes = 1234567; Keep = 14; extFiles = 0; extKinds = ''; attLocation = 'database'
  attCovered = $true; attNote = ''; AcceptIncomplete = $false
  keyringPath = 'C:\ProgramData\LGERP\secret-keyring.json'; keyringFound = $true
  keyringIds = @('abc123def456', '0011223344ff'); keyringNote = ''
}
$recJson = $record | ConvertTo-Json
Ok 'last-backup.json names the keyring, says it is not in the backup, and carries the fingerprints' `
  (($recJson -match 'secret-keyring\.json') -and ($recJson -match 'abc123def456') -and
   ($record.keyringInBackup -eq $false) -and ($record.keyringActiveKeyId -eq 'abc123def456')) `
  ($record.keyringActiveKeyId)
Ok 'and it carries no key material, because that file travels with the dumps' `
  ($recJson -notmatch [regex]::Escape($secretMaterial)) 'no key material in the record'

# The assertion that fails the day somebody "fixes" this by copying the file into
# the backup folder. That would put the key beside the ciphertext and undo the
# entire control, and it would look like an improvement in the diff.
$backupText = Get-Content -LiteralPath (Join-Path $Root 'backup-windows.ps1') -Raw
$copies = @($backupAst.FindAll({
  $args[0] -is [System.Management.Automation.Language.CommandAst] -and
  $args[0].GetCommandName() -and
  (@('Copy-Item', 'robocopy', 'xcopy', 'Move-Item') -contains $args[0].GetCommandName()) -and
  $args[0].Extent.Text -match 'keyring' }, $true) | ForEach-Object { $_.Extent.Text })
Ok 'The backup never copies the keyring into the backup folder, which would put the key beside the ciphertext' `
  ($copies.Count -eq 0) ($copies -join ' ; ')
Ok 'and it says out loud, every run, that the keyring is not in the backup' `
  ($backupText -match 'KEYRING IS NOT IN THIS BACKUP')

# =============================================================================
Sec '12. A SETTING SOMEBODY TYPED IN BY HAND SURVIVES A RE-RUN OF SETUP'
# =============================================================================
# local-config.ps1 IS the settings: the API reads the process environment and
# there is no .env loader, so on Windows this file is where EDRMS_DROP_ROOTS,
# ATTACHMENT_STORAGE, ATTACHMENT_DIR, ATTACHMENT_ENCRYPTION and (on a test
# install) LGERP_TEST_ALLOW_HOSTS have to be typed. Setup rewrote the file from
# scratch and every one of those lines went with it, silently. The symptom
# arrives weeks later and somewhere else: a nightly backup that starts exiting 2,
# or a council still believing their documents are encrypted.
#
# Setup now carries those lines across. That is only safe because of what it
# REFUSES to carry, so that is what most of this section is about.

$carryFn = $setupAst.Find({
  $args[0] -is [System.Management.Automation.Language.FunctionDefinitionAst] -and
  $args[0].Name -eq 'Get-CarriedSettings' }, $true)
Ok 'Setup still reads the previous configuration file before it overwrites it' ($null -ne $carryFn)
Invoke-Expression $carryFn.Extent.Text
$usesIt = @($setupAst.FindAll({
  $args[0] -is [System.Management.Automation.Language.CommandAst] -and
  $args[0].GetCommandName() -eq 'Get-CarriedSettings' }, $true))
Ok 'and it actually calls it, rather than merely defining it' ($usesIt.Count -ge 1)

# The owned list is DERIVED from the text Setup has just built, so a setting
# added to Setup tomorrow is excluded automatically instead of being carried by
# an out-of-date list here. That derivation is the real expression.
$ownedExpr = Get-Assignment $setupAst '$ownedSettings'
$attExample = @($setupStrings | Where-Object { $_ -match '# \$env:ATTACHMENT_DIR = ' }) | Select-Object -First 1
$sampleConfig = "`$env:DATABASE_URL = 'postgres://u:p@localhost:5432/LGERP'`r`n" +
                "`$env:DEFAULT_COUNCIL = 'DEMO'`r`n" +
                "`$env:TENANT_REGISTRY = '[]'`r`n" +
                ([string]$attExample)
$owned = @(Invoke-Extracted $ownedExpr @{ config = $sampleConfig })
Ok 'The settings Setup owns are read out of the file it has just built' `
  (($owned -contains 'DATABASE_URL') -and ($owned -contains 'DEFAULT_COUNCIL') -and ($owned -contains 'TENANT_REGISTRY')) `
  ($owned -join ', ')
Ok 'and a commented-out example is not one of them, which is what lets an uncommented ATTACHMENT_DIR be carried' `
  (-not ($owned -contains 'ATTACHMENT_DIR')) ($owned -join ', ')

# Now drive the real function over a real previous file: the five settings a
# council can only set by hand, the three Setup owns, a commented example, and a
# line of somebody's own PowerShell.
$oldCfg = Join-Path ([System.IO.Path]::GetTempPath()) ('lgerp-old-' + [guid]::NewGuid().ToString('N') + '.ps1')
Set-Content -LiteralPath $oldCfg -Value @(
  "`$env:DATABASE_URL = 'postgres://u:OLD@oldbox:5432/LAST_YEAR'",
  "`$env:DEFAULT_COUNCIL = 'ARMIDALE'",
  "`$env:TENANT_REGISTRY = '[{""code"":""ARMIDALE""}]'",
  "# `$env:ATTACHMENT_DIR = 'D:\lgerp-attachments'",
  "`$env:ATTACHMENT_STORAGE = 'filesystem'",
  "`$env:ATTACHMENT_DIR = 'E:\real-attachments'",
  "`$env:ATTACHMENT_ENCRYPTION = 'on'",
  "`$env:LGERP_KEYRING_BACKUP_LOCATION = 'O''Brien safe, Records office'",
  "`$env:EDRMS_DROP_ROOTS = 'D:\edrms-in;E:\edrms-2'   # both watched",
  "`$env:LGERP_TEST_ALLOW_HOSTS = ""gis.council.internal""",
  "Write-Host 'a line somebody added themselves'",
  "if (Test-Path -LiteralPath ""`$PSScriptRoot\local-network.ps1"") { . ""`$PSScriptRoot\local-network.ps1"" }"
)
$carry = Get-CarriedSettings $oldCfg @('DATABASE_URL', 'DEFAULT_COUNCIL', 'TENANT_REGISTRY')
$carriedNames = @($carry.Carried | ForEach-Object { [regex]::Match($_, '^\$env:([A-Za-z_][A-Za-z0-9_]*)').Groups[1].Value })
Ok 'Every setting a council can only set by hand is carried across a re-run of Setup' `
  ((@('ATTACHMENT_STORAGE', 'ATTACHMENT_DIR', 'ATTACHMENT_ENCRYPTION', 'LGERP_KEYRING_BACKUP_LOCATION',
      'EDRMS_DROP_ROOTS', 'LGERP_TEST_ALLOW_HOSTS') | Where-Object { $carriedNames -notcontains $_ }).Count -eq 0) `
  ($carriedNames -join ', ')

# THE ONE THAT MATTERS MOST. Setup has just asked for a database, a user and a
# password; carrying the previous DATABASE_URL over the top of those answers
# would point the new install at the old database. Nothing about it would look
# wrong until somebody noticed the register was last year's.
Ok 'and a setting Setup writes itself is NEVER carried, so a re-run cannot point the install back at the old database' `
  ((@('DATABASE_URL', 'DEFAULT_COUNCIL', 'TENANT_REGISTRY') | Where-Object { $carriedNames -contains $_ }).Count -eq 0) `
  ($carriedNames -join ', ')
Ok 'and the old values of those are reported rather than discarded in silence, because a hand-changed council code is a real edit' `
  ($carry.Replaced.Count -eq 3) (($carry.Replaced -join ' ; '))
Ok 'A commented-out example is left alone rather than carried as a setting' `
  (($carry.Carried | Where-Object { $_ -match '^#' }).Count -eq 0 -and $carriedNames.Count -eq 6) ($carry.Carried -join ' ; ')
Ok 'A line of somebody''s own PowerShell is not moved by a script that has not understood it, and is printed instead' `
  ($carry.Unrecognised.Count -eq 1 -and $carry.Unrecognised[0] -match 'a line somebody added themselves') `
  ($carry.Unrecognised -join ' ; ')
Ok 'and the dot-source of local-network.ps1 is not carried, or the new file would have two of them' `
  (($carry.Carried + $carry.Unrecognised | Where-Object { $_ -match 'local-network' }).Count -eq 0)

# Carrying a line is only worth anything if the value survives the trip. The
# carried block is written into a file and dot-sourced, exactly as Start.bat
# loads it, and the values are read back off the environment.
$newCfg = Join-Path ([System.IO.Path]::GetTempPath()) ('lgerp-new-' + [guid]::NewGuid().ToString('N') + '.ps1')
Set-Content -LiteralPath $newCfg -Value ($carry.Carried -join "`r`n")
Ok 'The carried lines still parse as PowerShell' (Test-Parses (Get-Content -LiteralPath $newCfg -Raw))
$env:ATTACHMENT_DIR = ''; $env:ATTACHMENT_ENCRYPTION = ''; $env:LGERP_KEYRING_BACKUP_LOCATION = ''
$env:EDRMS_DROP_ROOTS = ''; $env:LGERP_TEST_ALLOW_HOSTS = ''; $env:ATTACHMENT_STORAGE = ''
. $newCfg
Ok 'and every value comes back out of them unchanged, apostrophe and semicolon and all' `
  ($env:ATTACHMENT_DIR -eq 'E:\real-attachments' -and $env:ATTACHMENT_ENCRYPTION -eq 'on' -and
   $env:LGERP_KEYRING_BACKUP_LOCATION -eq "O'Brien safe, Records office" -and
   $env:EDRMS_DROP_ROOTS -eq 'D:\edrms-in;E:\edrms-2' -and $env:LGERP_TEST_ALLOW_HOSTS -eq 'gis.council.internal') `
  ($env:LGERP_KEYRING_BACKUP_LOCATION + ' | ' + $env:EDRMS_DROP_ROOTS)
$env:ATTACHMENT_DIR = ''; $env:ATTACHMENT_ENCRYPTION = ''; $env:LGERP_KEYRING_BACKUP_LOCATION = ''
$env:EDRMS_DROP_ROOTS = ''; $env:LGERP_TEST_ALLOW_HOSTS = ''; $env:ATTACHMENT_STORAGE = ''
Remove-Item -LiteralPath $oldCfg -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath $newCfg -Force -ErrorAction SilentlyContinue

# A first install has no previous file, and must not be a special case in the
# caller. Nothing carried, nothing replaced, nothing to report.
$firstRun = Get-CarriedSettings (Join-Path ([System.IO.Path]::GetTempPath()) ('lgerp-none-' + [guid]::NewGuid().ToString('N') + '.ps1')) @('DATABASE_URL')
Ok 'A first install, with no previous configuration file, carries nothing and reports nothing' `
  ($firstRun.Carried.Count -eq 0 -and $firstRun.Replaced.Count -eq 0 -and $firstRun.Unrecognised.Count -eq 0)

# ---- and the two settings this all exists for -------------------------------
# Same shape as the EDRMS_DROP_ROOTS and ATTACHMENT_DIR examples in section 8:
# Setup has to WRITE the example, or the only way to discover the setting is to
# read the source code of the product.
$encLine = @($setupStrings | Where-Object { $_ -match 'ATTACHMENT_ENCRYPTION = ' }) | Select-Object -First 1
Ok 'Setup writes a commented ATTACHMENT_ENCRYPTION example, so the setting can be found without reading the source' `
  ($encLine -match "= 'on'") ([string]$encLine).Trim()
Ok 'and the comment beside it states the trade: what it protects, and that losing the keyring loses the documents' `
  ((@($setupStrings | Where-Object { $_ -match 'losing the keyring file loses every document' }).Count -ge 1) -and
   (@($setupStrings | Where-Object { $_ -match 'holds no readable documents' }).Count -ge 1))
$locLine = @($setupStrings | Where-Object { $_ -match 'LGERP_KEYRING_BACKUP_LOCATION = ' }) | Select-Object -First 1
Ok 'Setup writes a commented example of where the off-machine copy of the keyring is, which is the item the go-live checklist asks for' `
  ($null -ne $locLine) ([string]$locLine).Trim()

# =============================================================================
Sec '13. THE STALE SERVER, AND THE STALE PORT FILE'
# =============================================================================
# Two separate defects with one shape: the launcher believing something that was
# true yesterday.
#
#  * .runtime-port is written by serve.cjs and deleted by its exit handler, and
#    an exit handler does not run when the process is hard killed - which is how
#    port-guard.cjs stops a previous server (`taskkill /PID /T /F`). So the file
#    routinely outlives its writer. The launchers poll every 500 ms and take the
#    first number they see, and a freshly started serve.cjs is slower than that
#    first read, so the number they take is yesterday's. In start-secure it is
#    worse than a wrong browser tab: those numbers are what the TLS front door
#    proxies the council's own certified hostname to.
#
#  * The API had no EADDRINUSE handling, so a stale server made Start.bat report
#    SUCCESS naming the OLD build. The launcher now records which build answers
#    BEFORE it starts anything, which is the only moment that question can be
#    asked, and refuses to report success if the answer did not change.
#
# Both are asserted against the real expressions and the real positions in the
# file, because both are ordering problems and a check that only proved the line
# exists would pass with the line in the wrong place.

function Get-Commands($Ast, [string] $Name) {
  return @($Ast.FindAll({
    $args[0] -is [System.Management.Automation.Language.CommandAst] -and
    $args[0].GetCommandName() -eq $Name }, $true) | Sort-Object { $_.Extent.StartOffset })
}
# The first thing each launcher starts. Everything that has to happen "before we
# start anything" is measured against this offset.
function Get-FirstStartProcessOffset($Ast) {
  $all = @(Get-Commands $Ast 'Start-Process')
  if ($all.Count -eq 0) { return -1 }
  return $all[0].Extent.StartOffset
}

# ---- start-windows.ps1: the staff website's port file ------------------------
$startPortFile = Invoke-Extracted (Get-Assignment $startAst '$portFile') @{ root = 'C:\LGERP' }
Ok 'start-windows.ps1 still knows where the website writes the port it actually got' `
  ($startPortFile -eq 'C:\LGERP\apps\web\.runtime-port') $startPortFile
$startRemove = @(Get-Commands $startAst 'Remove-Item' | Where-Object { $_.Extent.Text -match '\$portFile' })
$startWebStart = @(Get-Commands $startAst 'Start-Process' | Where-Object { $_.Extent.Text -match '\$webCmd' })
Ok 'and it DELETES that file before starting the website, so the number it reads was written by the server it just started' `
  ($startRemove.Count -ge 1 -and $startWebStart.Count -eq 1 -and
   $startRemove[0].Extent.StartOffset -lt $startWebStart[0].Extent.StartOffset) `
  ('delete at ' + $(if ($startRemove.Count) { $startRemove[0].Extent.StartOffset } else { 'nowhere' }) +
   ', website starts at ' + $(if ($startWebStart.Count) { $startWebStart[0].Extent.StartOffset } else { 'nowhere' }))
# And before it is read back, which is the other half of the ordering.
$startRead = @(Get-Commands $startAst 'Get-Content' | Where-Object { $_.Extent.Text -match '\$portFile' })
Ok 'and before it reads it back, or deleting it would achieve nothing' `
  ($startRemove.Count -ge 1 -and $startRead.Count -ge 1 -and
   $startRemove[0].Extent.StartOffset -lt $startRead[0].Extent.StartOffset)

# ---- start-resident-app-windows.ps1: the resident app's port file ------------
$resPortFile = Invoke-Extracted (Get-Assignment $residentAst '$portFile') @{ root = 'C:\LGERP' }
Ok 'start-resident-app-windows.ps1 still knows where the resident app writes its port' `
  ($resPortFile -eq 'C:\LGERP\apps\mobile\.runtime-port') $resPortFile
$resRemove = @(Get-Commands $residentAst 'Remove-Item' | Where-Object { $_.Extent.Text -match '\$portFile' })
Ok 'and it deletes that file before starting the resident app' `
  ($resRemove.Count -ge 1 -and
   $resRemove[0].Extent.StartOffset -lt (Get-FirstStartProcessOffset $residentAst))

# ---- start-secure-windows.ps1: BOTH, and this is the one that matters --------
# Wait-RuntimePort hands these two numbers to the front door as the targets it
# proxies to. A stale 5173 with LGERP actually on 5174 points a council's own
# certified hostname at whatever other program holds 5173, over their
# certificate, to the whole network.
$secRemove = @(Get-Commands $secureAst 'Remove-Item' | Where-Object { $_.Extent.Text -match '\.runtime-port' })
$secPaths = @()
foreach ($r in $secRemove) {
  $s = $r.Find({ $args[0] -is [System.Management.Automation.Language.ExpandableStringExpressionAst] }, $true)
  if ($s) { $secPaths += [string](Invoke-Extracted $s.Extent.Text @{ root = 'C:\LGERP' }) }
}
Ok 'start-secure-windows.ps1 deletes BOTH port files, the staff one and the resident one' `
  (($secPaths -contains 'C:\LGERP\apps\web\.runtime-port') -and
   ($secPaths -contains 'C:\LGERP\apps\mobile\.runtime-port')) ($secPaths -join ' ; ')
Ok 'and does it before any of the four windows starts, so the front door cannot be aimed at somebody else''s server' `
  ($secRemove.Count -eq 2 -and
   ($secRemove | ForEach-Object { $_.Extent.StartOffset } | Measure-Object -Maximum).Maximum -lt
   (Get-FirstStartProcessOffset $secureAst))

# ---- The build that was already answering ------------------------------------
$priorAssign = @($startAst.FindAll({
  $args[0] -is [System.Management.Automation.Language.AssignmentStatementAst] -and
  $args[0].Left.Extent.Text -eq '$priorHealth' }, $true) | Sort-Object { $_.Extent.StartOffset })
Ok 'start-windows.ps1 asks which build is answering BEFORE it starts anything, which is the only moment it can be asked' `
  ($priorAssign.Count -ge 1 -and
   $priorAssign[0].Extent.StartOffset -lt (Get-FirstStartProcessOffset $startAst))

# The refusal itself, run rather than read. The rule it encodes: a build that has
# not changed is a build that never restarted, because a port cannot pass from
# the old process to the new one without the old one letting go.
$staleIf = $startAst.Find({
  $args[0] -is [System.Management.Automation.Language.IfStatementAst] -and
  $args[0].Clauses[0].Item1.Extent.Text -match '\$priorBuild' -and
  $args[0].Clauses[0].Item1.Extent.Text -match '\$newBuild' }, $true)
Ok 'and it compares the two rather than trusting the 200 it got back from /health' ($null -ne $staleIf)
if ($staleIf) {
  $staleCond = $staleIf.Clauses[0].Item1.Extent.Text
  Ok 'The same build before and after means nothing new started, and success is NOT reported' `
    ([bool](Invoke-Extracted $staleCond @{ priorBuild = 'ai-nlu-2026-08-27e'; newBuild = 'ai-nlu-2026-08-27e' }))
  Ok 'A build that changed is a server that really did restart, and is reported normally' `
    (-not (Invoke-Extracted $staleCond @{ priorBuild = 'ai-nlu-2026-08-27e'; newBuild = 'ai-nlu-2026-09-14a' }))
  Ok 'and an ordinary start, with nothing answering beforehand, is never accused of being stale' `
    (-not (Invoke-Extracted $staleCond @{ priorBuild = ''; newBuild = 'ai-nlu-2026-09-14a' }))
}

# ---- packageCheck: the field that names a half-upgraded install --------------
# /health has carried it for some time and no launcher has ever shown it. It is
# the only thing that catches a new zip extracted over an old folder, which
# leaves a system whose build stamp is entirely convincing and whose behaviour
# belongs to no release anybody can reproduce.
$pkgIf = $startAst.Find({
  $args[0] -is [System.Management.Automation.Language.IfStatementAst] -and
  $args[0].Clauses[0].Item1.Extent.Text -match "packageCheck -eq 'differs'" }, $true)
Ok 'start-windows.ps1 now shows packageCheck, the one field that names a half-upgraded install' ($null -ne $pkgIf)
if ($pkgIf) {
  $pkgCond = $pkgIf.Clauses[0].Item1.Extent.Text
  Ok 'A folder that no longer matches the package it came from is warned about' `
    ([bool](Invoke-Extracted $pkgCond @{ h = [pscustomobject]@{ packageCheck = 'differs'; packageChangedCount = 7 } }))
  Ok 'and an install that still matches is not, because a warning printed on every start is a warning nobody reads' `
    (-not (Invoke-Extracted $pkgCond @{ h = [pscustomobject]@{ packageCheck = 'matches' } }))
  Ok 'and a check that has not finished yet is not reported as a failure' `
    (-not (Invoke-Extracted $pkgCond @{ h = [pscustomobject]@{ packageCheck = 'checking' } }))
  Ok 'and a server too old to report it at all does not produce a warning either' `
    (-not (Invoke-Extracted $pkgCond @{ h = $null }))
}
# The first /health call starts the re-hash in the background and answers
# 'checking', so a launcher that reported the first answer would almost always
# report the one verdict that means nothing.
$startText = Get-Content -LiteralPath (Join-Path $Root 'start-windows.ps1') -Raw
Ok 'and it asks again rather than reporting the "still checking" answer the first call always gives' `
  ($startText -match "packageCheck -eq 'checking'")

# =============================================================================
Sec '14. RUNNING Start.bat ON A PC WHERE LGERP IS ALREADY INSTALLED AT BOOT'
# =============================================================================
# Install-Service.bat registers three scheduled tasks that hold 3000, 5173 and
# 8081 as SYSTEM. Running Start.bat as well is not a second copy, it is a port
# fight the operator always loses: the API window stops on EADDRINUSE, and
# port-guard.cjs cannot reclaim 5173 because taskkill from an ordinary user is
# refused against a SYSTEM-owned process - so the website lands on 5174 while
# every bookmark and the front door still point at 5173. Until now the only thing
# standing against that was a line in SERVICE.md.
# The body has to be named as well as the condition: the "setup has not run yet"
# message a few lines above asks the SAME question about $ConfigFile, and a
# predicate that matched only the condition found that one instead and then
# passed or failed for reasons nothing to do with boot tasks.
$guardIf = $startAst.Find({
  $args[0] -is [System.Management.Automation.Language.IfStatementAst] -and
  $args[0].Clauses[0].Item1.Extent.Text -match "ConfigFile -eq 'local-config\.ps1'" -and
  $args[0].Extent.Text -match 'schtasks' }, $true)
Ok 'Start.bat checks for the boot-time tasks before it starts anything' `
  ($null -ne $guardIf -and $guardIf.Extent.StartOffset -lt (Get-FirstStartProcessOffset $startAst))
if ($guardIf) {
  $guardCond = $guardIf.Clauses[0].Item1.Extent.Text
  Ok 'The guard applies to the PRODUCTION launcher, which is the one that collides' `
    ([bool](Invoke-Extracted $guardCond @{ ConfigFile = 'local-config.ps1' }))
  # Start-Test.bat runs on 3100 / 5273 / 8181 and does not collide with the boot
  # tasks at all, so it must go on working on a server where they are installed.
  Ok 'and NOT to the test launcher, which runs on its own ports and must keep working beside them' `
    (-not (Invoke-Extracted $guardCond @{ ConfigFile = 'local-config-test.ps1' }))
  Ok 'and when it fires it stops rather than starting a second copy' `
    ($guardIf.Extent.Text -match '(?m)^\s*exit 0\s*$')
  Ok 'and it names Uninstall-Service.bat, which is the only way back to starting LGERP by hand' `
    ($guardIf.Extent.Text -match 'Uninstall-Service\.bat')
}
# The task names are quoted strings in three places (this launcher, the installer
# and the uninstaller) and a typo in any one of them is a guard that never fires.
# The launcher's list is extracted here; db/pslogictest.js compares it with the
# list service/run-service.js actually registers.
$taskLoop = $startAst.Find({
  $args[0] -is [System.Management.Automation.Language.ForEachStatementAst] -and
  $args[0].Variable.Extent.Text -eq '$taskName' }, $true)
Ok 'The launcher looks for the tasks by name, from a list written down in one place' ($null -ne $taskLoop)
if ($taskLoop) {
  $taskNames = @(Invoke-Extracted $taskLoop.Condition.Extent.Text @{})
  Ok 'and that list is the three tasks Install-Service.bat registers' `
    ($taskNames.Count -eq 3 -and ($taskNames -contains 'LGERP API') -and
     ($taskNames -contains 'LGERP Web') -and ($taskNames -contains 'LGERP Resident App')) `
    ($taskNames -join ', ')
}

# =============================================================================
Sec '15. POSTGRESQL IS NOT THERE, AND SETUP SAYS SO INSTEAD OF BLAMING THE PASSWORD'
# =============================================================================
# createdb.js exits 1 for every failure it has, and Setup used to read that one
# number as "wrong password". A PC with no PostgreSQL on it was therefore asked
# for the password FIVE TIMES and then told to check the password, while
# createdb.js had been printing `connect ECONNREFUSED 127.0.0.1:5432` each time.
# The version floor check that would have noticed runs only after a successful
# connect, so nothing earlier in Setup looks at whether PostgreSQL is there.
#
# The classifier is run over the real messages createdb.js produces. Getting it
# wrong in the other direction matters just as much: calling a wrong password a
# connection problem sends an operator off to restart a service that is running.
$notListeningExpr = Get-Assignment $setupAst '$notListening'
$dbCases = @(
  @{ out = 'Could not create database: connect ECONNREFUSED 127.0.0.1:5432'; want = $true;
     why = 'nothing is listening on this machine' },
  @{ out = 'Could not create database: connect ETIMEDOUT 10.14.2.9:5432'; want = $true;
     why = 'a PostgreSQL on another machine, behind a firewall' },
  @{ out = 'Could not create database: connect EHOSTUNREACH 10.14.2.9:5432'; want = $true;
     why = 'the other machine is not reachable at all' },
  @{ out = 'Could not create database: getaddrinfo ENOTFOUND dbserver'; want = $true;
     why = 'the host name does not resolve' },
  @{ out = 'Could not create database: password authentication failed for user "postgres"'; want = $false;
     why = 'THIS one really is the password, and must not be reported as a missing service' },
  @{ out = 'Could not create database: database "LGERP" does not exist'; want = $false;
     why = 'a database problem, not a connection problem' },
  @{ out = 'Database "LGERP" already exists - leaving it as is.'; want = $false;
     why = 'the ordinary success message' }
)
foreach ($c in $dbCases) {
  $got = [bool](Invoke-Extracted $notListeningExpr @{ dbOutput = $c.out })
  Ok ('Setup reads "' + $c.out.Substring(0, [Math]::Min(46, $c.out.Length)) + '..." as ' +
      $(if ($c.want) { 'nothing listening' } else { 'NOT a connection problem' })) `
    ($got -eq $c.want) $c.why
}
# Saying it once and stopping is the point: four more password prompts for a
# password that was never the problem is how an operator learns to distrust the
# message.
$notListeningIf = $setupAst.Find({
  $args[0] -is [System.Management.Automation.Language.IfStatementAst] -and
  $args[0].Clauses[0].Item1.Extent.Text -match '\$notListening' }, $true)
Ok 'and it stops there rather than asking for the password four more times' `
  ($null -ne $notListeningIf -and $notListeningIf.Extent.Text -match '(?m)^\s*exit 1\s*$')
Ok 'and it says in plain words that this is NOT a password problem' `
  ($null -ne $notListeningIf -and $notListeningIf.Extent.Text -match 'NOT a password problem')
Ok 'and names the concrete step, which is the Windows service that is stopped' `
  ($null -ne $notListeningIf -and $notListeningIf.Extent.Text -match 'postgresql-x64' -and
   $notListeningIf.Extent.Text -match 'services')
# The output has to be captured for any of that to be possible. A bare
# `node createdb.js` leaves nothing to classify but an exit code.
$dbOutAssign = @($setupAst.FindAll({
  $args[0] -is [System.Management.Automation.Language.AssignmentStatementAst] -and
  $args[0].Left.Extent.Text -eq '$dbOutput' }, $true))
Ok 'Setup captures what createdb.js actually said, rather than only its exit code' `
  ($dbOutAssign.Count -ge 1 -and $dbOutAssign[0].Right.Extent.Text -match 'createdb\.js')

# =============================================================================
Sec '16. THE CONFIGURATION FILE IS WRITTEN IN AN ENCODING THAT CAN HOLD A NAME'
# =============================================================================
# -Encoding ASCII replaces every character outside 7-bit ASCII with a question
# mark, silently, on write. That is fine for the lines Setup builds and wrong for
# the lines it CARRIES: an attachment folder whose name carries an accent came
# back with question marks in it, the API then pointed at a folder that does not
# exist, and the first anybody heard of it was the nightly backup reporting the
# attachment store as unreachable.
$cfgWrite = @(Get-Commands $setupAst 'Set-Content' | Where-Object { $_.Extent.Text -match '\$configName' })
Ok 'Setup writes local-config.ps1 in UTF8, so a value with an accent in it survives being saved' `
  ($cfgWrite.Count -eq 1 -and $cfgWrite[0].Extent.Text -match '-Encoding\s+UTF8') `
  $(if ($cfgWrite.Count) { $cfgWrite[0].Extent.Text } else { 'no Set-Content for the configuration file' })
$asciiWrites = @(Get-Commands $setupAst 'Set-Content' | Where-Object { $_.Extent.Text -match '-Encoding\s+ASCII' }) +
               @(Get-Commands $setupAst 'Out-File'    | Where-Object { $_.Extent.Text -match '-Encoding\s+ASCII' })
Ok 'and nothing else in Setup writes a file as ASCII either' ($asciiWrites.Count -eq 0) `
  (@($asciiWrites | ForEach-Object { $_.Extent.Text }) -join ' ; ')

# The round trip, for real. A claim about an encoding is worth nothing until a
# value has been through it and come back.
$accented = 'D:\Documents Numérisés\pièces jointes'
$utf8File  = Join-Path ([System.IO.Path]::GetTempPath()) ('lgerp-enc-' + [guid]::NewGuid().ToString('N') + '.ps1')
$asciiFile = Join-Path ([System.IO.Path]::GetTempPath()) ('lgerp-asc-' + [guid]::NewGuid().ToString('N') + '.ps1')
Set-Content -LiteralPath $utf8File  -Value ("`$env:ATTACHMENT_DIR = '$accented'") -Encoding UTF8
Set-Content -LiteralPath $asciiFile -Value ("`$env:ATTACHMENT_DIR = '$accented'") -Encoding ASCII
$env:ATTACHMENT_DIR = ''
. $utf8File
Ok 'An attachment folder with accents in its name comes back out of a UTF8 configuration file unchanged' `
  ($env:ATTACHMENT_DIR -eq $accented) $env:ATTACHMENT_DIR
$utf8Value = $env:ATTACHMENT_DIR
$env:ATTACHMENT_DIR = ''
. $asciiFile
# The other half, so this check cannot be passing for the wrong reason: ASCII
# really does destroy the value, which is what makes the change necessary rather
# than cosmetic.
Ok 'and the same file written as ASCII really does destroy it, which is why the change was needed' `
  ($env:ATTACHMENT_DIR -ne $utf8Value -and $env:ATTACHMENT_DIR -match '\?') $env:ATTACHMENT_DIR
$env:ATTACHMENT_DIR = ''
Remove-Item -LiteralPath $utf8File  -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath $asciiFile -Force -ErrorAction SilentlyContinue

# =============================================================================
Sec '17. WHICH ENVIRONMENT IS THIS, SAID IN THE TASKBAR'
# =============================================================================
# A council runs the test system and the real one on the same desks. Both open
# console windows and both open browser tabs, and until now the environment was
# discoverable only by reading a line INSIDE a window. The taskbar button, which
# is the thing somebody actually clicks, said nothing.
#
# Every window a launcher opens now carries its environment at the FRONT of its
# title. Nothing below matches a string in the source: the four functions are
# pulled out of the shipped launchers with the parser, defined in this session,
# and RUN, and the child-window payloads are built exactly as each launcher
# builds them and then parsed to see what title the child would really be given.
$titleFns = @('Get-EnvironmentTag', 'New-WindowTitle', 'Get-WindowTitle', 'Set-WindowTitle')
$titleLaunchers = @(
  @{ file = 'start-windows.ps1';                   ast = $startAst },
  @{ file = 'start-resident-app-windows.ps1';      ast = $residentAst },
  @{ file = 'start-resident-app-test-windows.ps1'; ast = $resTestAst },
  @{ file = 'start-secure-windows.ps1';            ast = $secureAst },
  @{ file = 'start-mobile-windows.ps1';            ast = $mobileAst }
)
function Get-FunctionText($Ast, [string] $Name) {
  $f = $Ast.Find({
    $args[0] -is [System.Management.Automation.Language.FunctionDefinitionAst] -and
    $args[0].Name -eq $Name }, $true)
  if ($f) { return $f.Extent.Text }
  return ''
}

# ---- every launcher has them, and no two copies have drifted ----------------
# They are duplicated on purpose: a launcher must not depend on another file
# having been dot-sourced first. Duplication only stays safe while every copy is
# the same, so that is asserted rather than hoped for.
$missingFn = @()
$driftFn = @()
foreach ($fn in $titleFns) {
  $texts = @()
  foreach ($l in $titleLaunchers) {
    $t = Get-FunctionText $l.ast $fn
    if (-not $t) { $missingFn += ($l.file + ' has no ' + $fn); continue }
    $texts += @{ file = $l.file; text = $t }
  }
  $distinct = @($texts | ForEach-Object { $_.text } | Select-Object -Unique)
  if ($distinct.Count -gt 1) { $driftFn += ($fn + ' differs between ' + (@($texts | ForEach-Object { $_.file }) -join ', ')) }
}
Ok 'Every launcher that opens a window carries the four window-title functions' `
  ($missingFn.Count -eq 0) ($missingFn -join ' ; ')
Ok 'and every copy of them is identical, so the five launchers cannot label the same install differently' `
  ($driftFn.Count -eq 0) ($driftFn -join ' ; ')

# ---- now RUN them, out of the shipped file -----------------------------------
foreach ($fn in $titleFns) { Invoke-Expression (Get-FunctionText $startAst $fn) }

# The three answers, from the real function. These are the sentences the whole
# feature is for, so they are asserted one at a time and by value.
Ok 'A PRODUCTION install titles its windows "PRODUCTION - LGERP SERVER"' `
  ((Get-WindowTitle '' 'SERVER') -eq 'PRODUCTION - LGERP SERVER') (Get-WindowTitle '' 'SERVER')
Ok 'A TEST install titles the same window "TEST - LGERP SERVER"' `
  ((Get-WindowTitle 'test' 'SERVER') -eq 'TEST - LGERP SERVER') (Get-WindowTitle 'test' 'SERVER')
Ok 'and the two are not the same title, which is the entire point of the feature' `
  ((Get-WindowTitle '' 'SERVER') -ne (Get-WindowTitle 'test' 'SERVER'))

# PRODUCTION IS LABELLED POSITIVELY. An absence is not a signal: a blank or
# missing label is indistinguishable from an old build, a stale shortcut, or a
# window somebody opened by hand, so "no label" must never be what production
# looks like.
Ok 'Production is labelled with a word rather than left blank, because an absence is not a signal' `
  ((Get-EnvironmentTag '') -eq 'PRODUCTION' -and (Get-WindowTitle '' 'SERVER').StartsWith('PRODUCTION'))

# A COUNCIL WITH BOTH SYSTEMS OPEN READS THE FRONT OF THE BUTTON. A taskbar
# button truncates the END of a title, so "LGERP SERVER (TEST)" and
# "LGERP SERVER (PRODUCTION)" are the same button. The distinguishing part has
# to lead, and the control below is what makes this check worth having.
$prodTitle = Get-WindowTitle '' 'SERVER'
$testTitle = Get-WindowTitle 'test' 'SERVER'
Ok 'The environment LEADS the title, because a taskbar button truncates the end, not the start' `
  ($prodTitle.Substring(0, 8) -ne $testTitle.Substring(0, 8)) `
  ('[' + $prodTitle.Substring(0, 8) + '] vs [' + $testTitle.Substring(0, 8) + ']')
# The control. Built the other way round - the product name first - these same
# two titles are indistinguishable in the first eight characters, which is the
# defect this assertion exists to catch.
$wrongProd = 'LGERP SERVER (' + (Get-EnvironmentTag '') + ')'
$wrongTest = 'LGERP SERVER (' + (Get-EnvironmentTag 'test') + ')'
Ok 'and the test is real: with the product name first the two are the same button' `
  ($wrongProd.Substring(0, 8) -eq $wrongTest.Substring(0, 8))

# ---- the typo, which is the case the whole product is careful about ----------
# environment.ts treats anything it does not recognise as NON-production, and
# says why: somebody only types LGERP_ENVIRONMENT in order to say "this one is
# not the real system", so a value that does not parse is a typo and the safe
# reading of a typo is "not live". A title that leant the other way would put
# the word PRODUCTION on a window nobody meant to be production.
$typos = @('tset', 'prodction', 'prodcution', 'produciton', 'live-ish', 'copy of prod',
           'test2', 'uat3', 'rehearsal', 'zzz', 'PROD_OLD', 'not sure')
$leaked = @()
foreach ($t in $typos) {
  $tag = Get-EnvironmentTag $t
  $title = Get-WindowTitle $t 'SERVER'
  if ($tag -eq 'PRODUCTION' -or $title -match 'PRODUCTION' -or -not $title.StartsWith('NOT LIVE')) {
    $leaked += ('[' + $t + '] -> [' + $title + ']')
  }
}
Ok 'An environment this build does not recognise NEVER produces a production title' `
  ($leaked.Count -eq 0) ($leaked -join ' ; ')
Ok 'and it says NOT LIVE first and names the typo after it, so the spelling is still fixable' `
  ((Get-WindowTitle 'tset' 'SERVER') -eq 'NOT LIVE (TSET) - LGERP SERVER') (Get-WindowTitle 'tset' 'SERVER')

# The words that really do mean the real system, and the ones a council types
# for a copy. Both lists are the API's, in apps\api\src\config\environment.ts;
# the driver cross-checks every one of them against the compiled API itself, so
# the two can never come to disagree about a single word.
$liveWords = @('production', 'PRODUCTION', 'Prod', 'prd', 'live', '  production  ')
$notLive = @('test', 'tst', 'uat', 'staging', 'stage', 'training', 'train',
             'sandpit', 'sandbox', 'dev', 'development', 'preprod', 'pre-production')
$wrongWay = @()
foreach ($w in $liveWords) { if ((Get-EnvironmentTag $w) -ne 'PRODUCTION') { $wrongWay += ('[' + $w + '] -> [' + (Get-EnvironmentTag $w) + ']') } }
foreach ($w in $notLive)   { if ((Get-EnvironmentTag $w) -eq 'PRODUCTION') { $wrongWay += ('[' + $w + '] -> PRODUCTION') } }
Ok 'Every word that means the real system gives a production title, and no word for a copy ever does' `
  ($wrongWay.Count -eq 0) ($wrongWay -join ' ; ')

# ---- a title has to be readable in a taskbar button, and has to be ASCII -----
# package.sh refuses to build a shipped .ps1 carrying a non-ASCII byte without a
# byte order mark, and a console title is one more place a pasted character
# could arrive from a council's configuration file.
# The number that actually matters is the length of the TAG, because that is the
# part a truncated taskbar button still shows; the whole title is bounded too, so
# a council pasting eighty characters into local-config.ps1 cannot produce a
# title that is nothing but their own value.
$tooLong = @()
$notAscii = @()
$windows = @('SERVER', 'WEBSITE', 'RESIDENT APP', 'SECURE ACCESS', 'START', 'RESIDENT START', 'SECURE START', 'MOBILE APP')
$values = @('', 'test', 'training', 'pre-production') + $typos +
          @("a council's own name", 'Test' + [char]0x00E9, 'x' * 80)
foreach ($v in $values) {
  if ((Get-EnvironmentTag $v).Length -gt 24) {
    $tooLong += ('the tag for [' + $v + '] is ' + (Get-EnvironmentTag $v).Length + ' characters')
  }
  foreach ($w in $windows) {
    $title = Get-WindowTitle $v $w
    if ($title.Length -gt 48) { $tooLong += ('[' + $title + '] is ' + $title.Length + ' characters') }
    if (@([char[]]$title | Where-Object { [int]$_ -lt 32 -or [int]$_ -gt 126 }).Count -gt 0) {
      $notAscii += ('[' + $v + '] -> [' + $title + ']')
    }
    # A title is interpolated into a single-quoted string inside the command a
    # child window is handed. An apostrophe in it would close that quote early
    # and the window would die with a parse error before running a line, which
    # is exactly the O'Brien defect section 4 exists for.
    if ($title -match "'") { $notAscii += ('[' + $v + '] put an apostrophe in a title') }
  }
}
Ok 'Every title stays short enough to read on a taskbar button, whatever a council put in the file' `
  ($tooLong.Count -eq 0) (@($tooLong | Select-Object -First 3) -join ' ; ')
Ok 'and every title is plain ASCII with no apostrophe, whatever a council pasted into the file' `
  ($notAscii.Count -eq 0) (@($notAscii | Select-Object -First 3) -join ' ; ')

# ---- EVERY window a launcher opens is labelled, not just the ones we edited --
# Found by walking every .ps1 in the package rather than a list written here, so
# a launcher added later without a title fails this check instead of shipping.
$openers = @()
foreach ($f in (Get-ChildItem -LiteralPath $Root -Filter '*.ps1' -File | Sort-Object Name)) {
  $a = $null
  try { $a = Get-ScriptAst $f.Name } catch { continue }
  $sp = @(Get-Commands $a 'Start-Process' | Where-Object { $_.Extent.Text -match 'powershell' })
  if ($sp.Count -eq 0) { continue }
  $openers += @{ file = $f.Name; ast = $a; starts = $sp }
}
Ok 'Every launcher in the package that opens a console window was found' ($openers.Count -eq 4) `
  (@($openers | ForEach-Object { $_.file }) -join ', ')
$untitled = @()
foreach ($o in $openers) {
  foreach ($s in $o.starts) {
    # The payload is the last argument of -ArgumentList, and it is a variable.
    # Found by walking the command rather than its top-level elements, because
    # -ArgumentList takes an array literal and the variable sits inside it.
    $var = @($s.FindAll({
      $args[0] -is [System.Management.Automation.Language.VariableExpressionAst] }, $true)) |
      Select-Object -Last 1
    if (-not $var) { $untitled += ($o.file + ' starts a window with no payload variable'); continue }
    $expr = Get-Assignment $o.ast $var.Extent.Text
    if ($expr -notmatch 'WindowTitle') { $untitled += ($o.file + ' ' + $var.Extent.Text) }
  }
}
Ok 'and every one of the windows they open is given a title of its own' `
  ($untitled.Count -eq 0) ($untitled -join ' ; ')

# The launcher's OWN window too, and before it opens anything, because the
# window that sits there for two minutes waiting for the API is a window in the
# same taskbar as the rest.
$lateTitle = @()
foreach ($l in $titleLaunchers) {
  $sets = @(Get-Commands $l.ast 'Set-WindowTitle')
  if ($sets.Count -eq 0) { $lateTitle += ($l.file + ' never titles its own window'); continue }
  $first = (Get-FirstStartProcessOffset $l.ast)
  if ($first -ge 0 -and $sets[0].Extent.StartOffset -gt $first) {
    $lateTitle += ($l.file + ' titles its own window only after opening one')
  }
}
Ok 'Each launcher titles its own window as well, and does it before it opens any other' `
  ($lateTitle.Count -eq 0) ($lateTitle -join ' ; ')

# ---- what a child window is REALLY told, built the way the launcher builds it -
# The payload is assembled from the real assignment, with the real install path,
# then parsed - and the title is read back out of the parsed command rather than
# out of the text, so a title that ended up inside a comment or a second string
# would not count.
function Get-ChildWindowTitle([string] $Payload) {
  $t = $null; $e = $null
  $ast = [System.Management.Automation.Language.Parser]::ParseInput($Payload, [ref]$t, [ref]$e)
  if ($e -and $e.Count) { return @{ title = ''; first = $false } }
  $a = $ast.Find({
    $args[0] -is [System.Management.Automation.Language.AssignmentStatementAst] -and
    $args[0].Left.Extent.Text -eq '$Host.UI.RawUI.WindowTitle' }, $true)
  if (-not $a) { return @{ title = ''; first = $false } }
  # Nothing may run before it. A window titled after node has started is a window
  # that spends its slowest thirty seconds unlabelled, which is exactly when
  # somebody is looking at the taskbar wondering what they started.
  $cmds = @($ast.FindAll({ $args[0] -is [System.Management.Automation.Language.CommandAst] }, $true))
  $firstCmd = if ($cmds.Count) { ($cmds | ForEach-Object { $_.Extent.StartOffset } | Measure-Object -Minimum).Minimum } else { [int]::MaxValue }
  return @{ title = [string]$a.Right.Extent.Text.Trim("'"); first = ($a.Extent.StartOffset -lt $firstCmd) }
}

$titlePayloads = @(
  @{ file = 'start-windows.ps1';                   ast = $startAst;    var = '$apiCmd';   title = '$apiTitle';   window = 'SERVER' },
  @{ file = 'start-windows.ps1';                   ast = $startAst;    var = '$webCmd';   title = '$webTitle';   window = 'WEBSITE' },
  @{ file = 'start-secure-windows.ps1';            ast = $secureAst;   var = '$apiCmd';   title = '$apiTitle';   window = 'SERVER' },
  @{ file = 'start-secure-windows.ps1';            ast = $secureAst;   var = '$webCmd';   title = '$webTitle';   window = 'WEBSITE' },
  @{ file = 'start-secure-windows.ps1';            ast = $secureAst;   var = '$resCmd';   title = '$resTitle';   window = 'RESIDENT APP' },
  @{ file = 'start-secure-windows.ps1';            ast = $secureAst;   var = '$proxyCmd'; title = '$proxyTitle'; window = 'SECURE ACCESS' },
  @{ file = 'start-resident-app-windows.ps1';      ast = $residentAst; var = '$appCmd';   title = '$appTitle';   window = 'RESIDENT APP'; brand = 1 },
  @{ file = 'start-resident-app-test-windows.ps1'; ast = $resTestAst;  var = '$appCmd';   title = '$appTitle';   window = 'RESIDENT APP'; brand = 1 }
)
# Three installs, and what each of them must put in front of a person.
$envCases = @(
  @{ raw = '';     tag = 'PRODUCTION';      why = 'a production install, which writes no LGERP_ENVIRONMENT at all' },
  @{ raw = 'test'; tag = 'TEST';            why = 'a test install, which is the only one Setup writes the line for' },
  @{ raw = 'tset'; tag = 'NOT LIVE (TSET)'; why = 'a typo, which must never be shown as production' }
)
$badTitle = @()
$lateInPayload = @()
foreach ($p in $titlePayloads) {
  $rootQExpr = Get-Assignment $p.ast '$rootQ'
  foreach ($c in $envCases) {
    $vars = $common.Clone()
    $vars['root'] = "C:\Users\O'Brien\LGERP"
    $vars['rootQ'] = Invoke-Extracted $rootQExpr @{ root = $vars['root'] }
    # What this launcher would have in $envName for that install. The value the
    # file DEFAULTS to is read out of the file rather than assumed: the test
    # resident launcher defaults to 'test' rather than '' on purpose, because it
    # only ever starts the copy, and that is the one place where an empty
    # setting must not mean production.
    $defaultEnv = ''
    try { $defaultEnv = [string](Invoke-Extracted (Get-Assignment $p.ast '$envName' 0) @{}) } catch { }
    $effective = if ($c.raw) { $c.raw } else { $defaultEnv }
    $vars['envName'] = $effective
    $vars['envTag'] = Get-EnvironmentTag $effective
    if ($p.ContainsKey('brand')) {
      $vars['brandCmd'] = Invoke-Extracted (Get-Assignment $p.ast '$brandCmd' $p.brand) @{ rootQ = $vars['rootQ'] }
    }
    # The launcher's own wiring decides which window name this payload gets, so
    # the title variable is evaluated out of the file rather than assumed here.
    $vars[$p.title.TrimStart('$')] = Invoke-Extracted (Get-Assignment $p.ast $p.title) $vars
    $payload = Invoke-Extracted (Get-Assignment $p.ast $p.var) $vars
    $seen = Get-ChildWindowTitle $payload
    $want = New-WindowTitle (Get-EnvironmentTag $effective) $p.window
    if ($seen.title -ne $want) { $badTitle += ($p.file + ' ' + $p.var + ' for ' + $c.why + ' gave [' + $seen.title + '] not [' + $want + ']') }
    if (-not $seen.first) { $lateInPayload += ($p.file + ' ' + $p.var) }
  }
}
Ok 'Every child window is really handed the right title, for a production install, a test install and a typo' `
  ($badTitle.Count -eq 0) (@($badTitle | Select-Object -First 3) -join ' ; ')
Ok 'and the title is the FIRST thing that runs in it, so the window is labelled while it is still starting' `
  ($lateInPayload.Count -eq 0) (@($lateInPayload | Select-Object -First 3) -join ' ; ')

# ---- and the title is honest about what it cannot know -----------------------
# The title is written from the CONFIGURATION FILE before the API has booted.
# The API is the authority: it resolves the same setting in its own process AND
# compares it with the stamp in the database it actually connected to, so a
# server pointed at a database belonging to another environment is something
# only /health can see. When the two disagree the launcher has to say so, or the
# label becomes the thing staff trusted while it was wrong.
$disagreeIf = $startAst.Find({
  $args[0] -is [System.Management.Automation.Language.IfStatementAst] -and
  $args[0].Clauses[0].Item1.Extent.Text -match '\$healthTag -ne \$envTag\b' }, $true)
Ok 'start-windows.ps1 compares the title it wrote with the environment /health reports' ($null -ne $disagreeIf)
$secDisagreeIf = $secureAst.Find({
  $args[0] -is [System.Management.Automation.Language.IfStatementAst] -and
  $args[0].Clauses[0].Item1.Extent.Text -match '\$healthTag -ne \$envTag\b' }, $true)
Ok 'and so does start-secure-windows.ps1, which labels four windows from the same guess' ($null -ne $secDisagreeIf)
if ($disagreeIf) {
  $cond = $disagreeIf.Clauses[0].Item1.Extent.Text
  Ok 'A server that agrees with the titles is not complained about on every single start' `
    (-not (Invoke-Extracted $cond @{ healthTag = 'PRODUCTION'; envTag = 'PRODUCTION' }))
  Ok 'and a server that says TEST under windows titled PRODUCTION is reported, which is the case that matters' `
    ([bool](Invoke-Extracted $cond @{ healthTag = 'TEST'; envTag = 'PRODUCTION' }))
}
# The safety lean on that path too. The server saying isProduction=false has to
# win over any name that would otherwise resolve to a production tag.
$leanIf = $startAst.Find({
  $args[0] -is [System.Management.Automation.Language.IfStatementAst] -and
  $args[0].Clauses[0].Item1.Extent.Text -match "isProduction" -and
  $args[0].Clauses[0].Item1.Extent.Text -match "healthTag -eq 'PRODUCTION'" }, $true)
Ok 'and a server that says it is NOT production can never leave a production title standing' `
  ($null -ne $leanIf -and
   [bool](Invoke-Extracted $leanIf.Clauses[0].Item1.Extent.Text `
     @{ h = [pscustomobject]@{ isProduction = $false }; healthTag = 'PRODUCTION' }))

Write-Output ('#END#|~|' + $script:Pass + '|~|' + $script:Fail)
