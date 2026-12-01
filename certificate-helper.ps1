# =============================================================================
# LGERP - the certificate helper.
#
# This is not run on its own. Configure-Network.bat calls it. It exists as its
# own file because "which certificate, and where does it come from" is a
# separate question from "what hostname will people type", it is the question
# that gets answered again at renewal time, and it is the one that needs a page
# of explanation rather than a prompt.
#
# -----------------------------------------------------------------------------
# THE THREE SITUATIONS A COUNCIL IS ACTUALLY IN
# -----------------------------------------------------------------------------
#  1. THEY HAVE AN INTERNAL CA. Most likely by a distance: a NSW council running
#     Active Directory almost certainly runs Active Directory Certificate
#     Services, every domain-joined PC already trusts it, and IT can issue a
#     certificate for an internal name in about five minutes. This is the best
#     outcome available to a council and the one this script tries first, by
#     looking in the Windows certificate store for a certificate that already
#     covers the names being configured.
#
#  2. THEY HAVE A PUBLIC CERTIFICATE, because the resident app is going to be
#     published on a real internet name. Then they have a .pfx or a .pem pair
#     from a commercial CA or from Let's Encrypt, and this script simply takes
#     the file.
#
#  3. THEY HAVE NOTHING, and need the system working this afternoon. Then this
#     script makes a self-signed certificate - and says plainly what that is and
#     is not worth. It encrypts. It does not authenticate. Every browser warns.
#     That is a real improvement on plain HTTP (a password on the wire is now
#     unreadable, and the resident PWA becomes installable) and it is NOT the
#     finished job.
#
# -----------------------------------------------------------------------------
# WHY IT EXPORTS TO A .PFX FILE
# -----------------------------------------------------------------------------
# Node cannot read the Windows certificate store. Whatever a council has, the
# proxy needs it as a file. So a certificate found or created in the store is
# exported to certs\lgerp.pfx with a long random password that this script
# generates and records - nobody has to invent, type or remember one.
#
# The private key must be exportable for that to work. Some AD CS templates mark
# keys non-exportable on purpose, and when that is the case this script says so
# and says what to ask for, rather than failing with a COM error.
# =============================================================================

param(
  [Parameter(Mandatory = $true)][string[]] $Hostnames,
  [Parameter(Mandatory = $true)][string]   $CertDir,
  [switch] $NonInteractive
)

$ErrorActionPreference = 'Stop'
# See the note in backup-windows.ps1: under PowerShell 7.4+ a non-zero exit from
# a native command becomes a terminating error, which would make every
# `if ($LASTEXITCODE -ne 0)` below unreachable and replace a sentence written for
# the operator with a stack trace.
if ($PSVersionTable.PSVersion.Major -ge 7) { $PSNativeCommandUseErrorActionPreference = $false }

function Write-Head($text) {
  Write-Host ''
  Write-Host $text -ForegroundColor Cyan
  Write-Host ('-' * $text.Length) -ForegroundColor Cyan
}
function Write-Do($text)   { Write-Host "  $text" }
function Write-Warn($text) { Write-Host "  $text" -ForegroundColor Yellow }
function Write-Good($text) { Write-Host "  $text" -ForegroundColor Green }
function Write-Bad($text)  { Write-Host "  $text" -ForegroundColor Red }

# A password nobody has to remember. 32 bytes of cryptographic randomness,
# base64'd - it is written into local-network.ps1 next to the database password,
# which is already the file on this machine that must never be shared.
function New-StrongPassword {
  $bytes = New-Object 'System.Byte[]' 32
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  return [Convert]::ToBase64String($bytes)
}

# Every DNS name a certificate covers, lower-cased. Read from the Subject
# Alternative Name extension, because that is the only place a modern browser
# looks - a certificate whose Common Name is right but which has no matching SAN
# is rejected by Chrome, Edge and Safari alike.
function Get-CertDnsNames($cert) {
  $names = @()
  foreach ($ext in $cert.Extensions) {
    if ($ext.Oid.Value -eq '2.5.29.17') {
      foreach ($line in ($ext.Format($true) -split "`r?`n")) {
        if ($line -match 'DNS Name=(.+)$') { $names += $matches[1].Trim().ToLower() }
      }
    }
  }
  return $names
}

# Does a certificate's name list cover this hostname? Honours a single leading
# wildcard label, because *.council.nsw.gov.au is a very common thing to be
# handed and it genuinely does cover both of our names.
function Test-NameCovered([string[]] $CertNames, [string] $Wanted) {
  $w = $Wanted.ToLower()
  foreach ($n in $CertNames) {
    if ($n -eq $w) { return $true }
    if ($n.StartsWith('*.')) {
      $suffix = $n.Substring(1)
      if ($w.EndsWith($suffix) -and -not $w.Substring(0, $w.Length - $suffix.Length).Contains('.')) { return $true }
    }
  }
  return $false
}

# -----------------------------------------------------------------------------
# Look in the Windows certificate store for something that already fits.
#
# This is the step that quietly does the right thing for the council in
# situation 1. If their AD CS has already issued this machine a certificate for
# its own name (auto-enrolment does exactly that), it is sitting in
# LocalMachine\My right now, every domain PC already trusts it, and nobody has
# to ask for anything.
# -----------------------------------------------------------------------------
function Find-StoreCertificates([string[]] $Wanted) {
  # Deliberately NOT called $matches: that is a PowerShell automatic variable
  # filled in by every -match operator, and shadowing it is a trap.
  $fits = @()
  try {
    $all = Get-ChildItem -Path Cert:\LocalMachine\My -ErrorAction Stop
  } catch {
    return @()
  }
  foreach ($c in $all) {
    if (-not $c.HasPrivateKey) { continue }                 # useless to a server
    if ($c.NotAfter -lt (Get-Date)) { continue }            # already expired
    $names = Get-CertDnsNames $c
    if ($names.Count -eq 0) { continue }
    $covers = $true
    foreach ($w in $Wanted) { if (-not (Test-NameCovered $names $w)) { $covers = $false; break } }
    if ($covers) { $fits += [pscustomobject]@{ Cert = $c; Names = $names } }
  }
  # Longest life first: at renewal time there are two valid certificates in the
  # store for a while, and the new one is the one you want.
  return @($fits | Sort-Object { $_.Cert.NotAfter } -Descending)
}

# -----------------------------------------------------------------------------
# Export a store certificate to a .pfx the proxy can read.
# -----------------------------------------------------------------------------
function Export-StoreCertificate($cert, [string] $PfxPath, [string] $Password) {
  $secure = ConvertTo-SecureString -String $Password -AsPlainText -Force
  try {
    Export-PfxCertificate -Cert $cert -FilePath $PfxPath -Password $secure -ChainOption BuildChain -Force | Out-Null
    return $true
  } catch {
    Write-Host ''
    Write-Bad 'That certificate cannot be copied out of the Windows certificate store.'
    Write-Do  'Its private key is marked "not exportable", which is a deliberate setting on'
    Write-Do  'the template it was issued from - nothing is broken.'
    Write-Host ''
    Write-Do  'Ask whoever runs your certificate authority for either:'
    Write-Do  '  * the same certificate re-issued from a template that allows the key to be'
    Write-Do  '    exported, or'
    Write-Do  '  * a .pfx file of it, which they can produce on the CA itself.'
    Write-Do  'Then run Configure-Network.bat again and choose the .pfx option.'
    Write-Host ''
    return $false
  }
}

# -----------------------------------------------------------------------------
# Make a self-signed certificate. Situation 3.
# -----------------------------------------------------------------------------
function New-SelfSigned([string[]] $Names, [string] $PfxPath, [string] $Password) {
  Write-Head 'Creating a certificate for this server'
  Write-Do "Names: $($Names -join ', ')"
  Write-Host ''

  try {
    # Two years. Long enough that nobody is renewing a stopgap every ninety days;
    # short enough that a certificate nobody ever revisited eventually forces the
    # conversation. Windows will not create one longer than the machine's own
    # certificate policy allows in any case.
    $cert = New-SelfSignedCertificate `
      -DnsName $Names `
      -CertStoreLocation 'Cert:\LocalMachine\My' `
      -FriendlyName 'LGERP secure front door' `
      -KeyExportPolicy Exportable `
      -KeyLength 2048 `
      -KeyAlgorithm RSA `
      -HashAlgorithm SHA256 `
      -NotAfter (Get-Date).AddYears(2) `
      -KeyUsage DigitalSignature, KeyEncipherment `
      -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.1')   # Server Authentication
  } catch {
    Write-Bad 'Windows would not create the certificate.'
    Write-Do  "It said: $($_.Exception.Message)"
    Write-Host ''
    Write-Do  'This step needs administrator rights. Close this window, right-click'
    Write-Do  'Configure-Network.bat and choose "Run as administrator".'
    return $null
  }

  if (-not (Export-StoreCertificate $cert $PfxPath $Password)) { return $null }

  # Also drop a .cer next to it. This is the file IT deploys to staff and
  # resident machines to make the warning go away, and having it produced here
  # rather than described in a document is the difference between the council
  # doing it and not.
  $cerPath = [IO.Path]::ChangeExtension($PfxPath, '.cer')
  Export-Certificate -Cert $cert -FilePath $cerPath -Type CERT | Out-Null

  Write-Good 'Certificate created.'
  Write-Host ''
  Write-Head 'Please read this - what this certificate does and does not do'
  Write-Do 'IT DOES encrypt everything between a browser and this server. Staff passwords,'
  Write-Do 'session tokens and resident details stop crossing your network in the clear,'
  Write-Do 'and the resident app becomes installable on phones with offline support.'
  Write-Host ''
  Write-Warn 'IT DOES NOT prove to anyone that this really is your council''s server.'
  Write-Warn 'It signed itself. Nothing vouches for it. So every browser will show'
  Write-Warn '"Your connection is not private" until the certificate is installed on the'
  Write-Warn 'machines that use the system.'
  Write-Host ''
  Write-Do 'To remove the warning, give your IT team this file:'
  Write-Do "    $cerPath"
  Write-Do 'and ask them to deploy it to Trusted Root Certification Authorities by Group'
  Write-Do 'Policy. That takes one policy and covers every domain-joined PC at once.'
  Write-Host ''
  Write-Warn 'Residents'' own phones cannot be reached by Group Policy. If residents outside'
  Write-Warn 'the council are going to use this system, a self-signed certificate is not'
  Write-Warn 'enough - they will see a warning you cannot fix, and they should not be taught'
  Write-Warn 'to click through certificate warnings. Get a certificate from your own'
  Write-Warn 'certificate authority (for staff) or a public one (for residents) instead.'
  Write-Host ''

  return [pscustomobject]@{ Pfx = $PfxPath; Password = $Password; SelfSigned = $true; Cer = $cerPath }
}

# -----------------------------------------------------------------------------
# The interactive flow.
# -----------------------------------------------------------------------------
function Invoke-CertificateSetup {
  if (-not (Test-Path -LiteralPath $CertDir)) { New-Item -ItemType Directory -Path $CertDir -Force | Out-Null }
  $pfxPath = Join-Path $CertDir 'lgerp.pfx'

  Write-Head 'Certificate'
  Write-Do "These addresses need to be on the certificate: $($Hostnames -join ', ')"

  # ---- Offer what is already in the store -----------------------------------
  $found = Find-StoreCertificates $Hostnames
  if ($found -and $found.Count -gt 0) {
    Write-Host ''
    Write-Good 'This computer already has a certificate that covers those addresses.'
    Write-Do   'That is the best option: it came from your own certificate authority, so the'
    Write-Do   'PCs on your network already trust it and nobody will see a warning.'
    Write-Host ''
    $i = 1
    foreach ($m in $found) {
      Write-Do ("  [{0}] {1}" -f $i, $m.Cert.Subject)
      Write-Do ("      issued by {0}" -f $m.Cert.Issuer)
      Write-Do ("      covers    {0}" -f ($m.Names -join ', '))
      Write-Do ("      expires   {0}  ({1} days)" -f $m.Cert.NotAfter.ToString('d MMM yyyy'), [int]($m.Cert.NotAfter - (Get-Date)).TotalDays)
      $i++
    }
    Write-Host ''
    Write-Do '  [F] Use a certificate file I already have (.pfx or .pem)'
    Write-Do '  [N] Make a new certificate on this computer'
    Write-Host ''
    $pick = Read-Host "  Which one? [1]"
    if (-not $pick) { $pick = '1' }
    if ($pick -match '^\d+$' -and [int]$pick -ge 1 -and [int]$pick -le $found.Count) {
      $chosen = $found[[int]$pick - 1]
      $pw = New-StrongPassword
      if (Export-StoreCertificate $chosen.Cert $pfxPath $pw) {
        Write-Host ''
        Write-Good "Using the certificate issued by $($chosen.Cert.Issuer)."
        return [pscustomobject]@{ Pfx = $pfxPath; Password = $pw; SelfSigned = $false; Cer = $null }
      }
      # Non-exportable: fall through to the file / new-certificate choice.
    } elseif ($pick -match '^[Nn]') {
      return New-SelfSigned $Hostnames $pfxPath (New-StrongPassword)
    }
    # anything else, including F, falls through to the file prompt
  } else {
    Write-Host ''
    Write-Do 'No certificate on this computer covers those addresses yet.'
  }

  # ---- A file they already have ---------------------------------------------
  Write-Host ''
  Write-Head 'Where is your certificate?'
  Write-Do 'If your IT team has given you a certificate file, type the full path to it.'
  Write-Do 'A .pfx (which is what a Windows certificate authority produces) or a .pem/.crt'
  Write-Do 'with its key file are both fine.'
  Write-Host ''
  Write-Do 'Press Enter with nothing typed and a certificate will be made for you on this'
  Write-Do 'computer instead - that works immediately, but browsers will warn about it.'
  Write-Host ''

  for ($try = 1; $try -le 3; $try++) {
    $path = (Read-Host '  Certificate file (or Enter to make one)').Trim('"').Trim()
    if (-not $path) { return New-SelfSigned $Hostnames $pfxPath (New-StrongPassword) }
    if (-not (Test-Path -LiteralPath $path)) {
      Write-Warn "There is no file at: $path"
      continue
    }
    $ext = [IO.Path]::GetExtension($path).ToLower()

    if ($ext -eq '.pfx' -or $ext -eq '.p12') {
      # The password is read privately and never displayed, exactly as Setup.bat
      # reads the database password.
      $secure = Read-Host '  Password for that certificate file (press Enter if it has none)' -AsSecureString
      $plain = [Runtime.InteropServices.Marshal]::PtrToStringAuto(
                 [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
      # Prove it opens NOW, while the person who knows the password is still
      # sitting here - rather than at 7am on the morning of go-live.
      try {
        $test = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2
        $test.Import($path, $plain, 'DefaultKeySet')
        $names = Get-CertDnsNames $test
        Write-Good "Opened it: $($test.Subject), expires $($test.NotAfter.ToString('d MMM yyyy'))."
        foreach ($h in $Hostnames) {
          if (-not (Test-NameCovered $names $h)) {
            Write-Warn "This certificate does not cover $h - browsers will warn on that address."
            Write-Do   "Ask for a certificate whose names include: $($Hostnames -join ', ')"
          }
        }
      } catch {
        Write-Warn 'That password did not open the certificate file. Try again.'
        continue
      }
      # Copy it in rather than pointing at wherever it happens to live now. A
      # path into somebody's Downloads folder is a certificate that disappears
      # when the machine is tidied, and the system stops starting.
      Copy-Item -LiteralPath $path -Destination $pfxPath -Force
      return [pscustomobject]@{ Pfx = $pfxPath; Password = $plain; SelfSigned = $false; Cer = $null }
    }

    if ($ext -in @('.pem', '.crt', '.cer')) {
      Write-Do 'A .pem certificate needs its private key file as well.'
      $keyPath = (Read-Host '  Private key file (.key or .pem)').Trim('"').Trim()
      if (-not (Test-Path -LiteralPath $keyPath)) { Write-Warn "There is no file at: $keyPath"; continue }
      $certCopy = Join-Path $CertDir 'lgerp-cert.pem'
      $keyCopy  = Join-Path $CertDir 'lgerp-key.pem'
      Copy-Item -LiteralPath $path    -Destination $certCopy -Force
      Copy-Item -LiteralPath $keyPath -Destination $keyCopy  -Force
      Write-Good 'Certificate and key copied into the LGERP folder.'
      Write-Do   'If your certificate authority also gave you an intermediate certificate,'
      Write-Do   'append it to the end of lgerp-cert.pem - without it, some phones will not'
      Write-Do   'trust the connection even though desktop browsers do.'
      return [pscustomobject]@{ Pem = $certCopy; Key = $keyCopy; SelfSigned = $false; Cer = $null }
    }

    Write-Warn "That file is a $ext, which is not a certificate this system can use."
    Write-Do   'Expected a .pfx (from a Windows certificate authority) or a .pem/.crt with its key.'
  }

  Write-Host ''
  Write-Do 'Making a certificate on this computer instead so you have something working.'
  return New-SelfSigned $Hostnames $pfxPath (New-StrongPassword)
}

Invoke-CertificateSetup
