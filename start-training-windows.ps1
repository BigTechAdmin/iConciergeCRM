# =============================================================================
# LGERP - start the TRAINING environment.
# Double-click Start-Training.bat to run this. Run Setup-Training.bat first (one time).
#
# This is the copy. It holds a copy of the council's data so that an upgrade, a
# rates run or a notification campaign can be rehearsed against something real -
# and it will not send anything to anybody:
#
#   * no email, no text messages, no push alerts, no card payments;
#   * blocked at the network, not by a setting somebody can forget;
#   * a pink band across the top of every screen, staff and resident, that
#     cannot be closed.
#
# It runs on its OWN ports, so it can be open at the same time as the real
# system:  API 3200, staff website 5373, resident app 8281 (Start-Resident-App-Training).
#
# -----------------------------------------------------------------------------
# It is a thin wrapper on purpose. Everything about starting LGERP - waiting for
# the API, finding the port the website actually got, opening the browser at the
# right one - lives in start-windows.ps1, so a fix there is a fix for both
# environments. What is here is the four things that differ.
#
# THE WINDOW TITLES ARE NOT AMONG THEM, DELIBERATELY. start-windows.ps1 reads
# LGERP_ENVIRONMENT out of whichever configuration file it was given and titles
# every window it opens with it, so this launcher's windows say TEST without
# this file saying anything. Labelling them here as well is how the two
# environments would come to be labelled by two different rules, which is the
# one thing that makes a label worth less than nothing: staff learn it is
# unreliable and stop reading it.
# =============================================================================
$ErrorActionPreference = 'Stop'
# See the note in backup-windows.ps1: under PowerShell 7.4+ a non-zero exit from
# a native command becomes a terminating error, which would make every
# `if ($LASTEXITCODE -ne 0)` below unreachable and replace a sentence written for
# the operator with a stack trace.
if ($PSVersionTable.PSVersion.Major -ge 7) { $PSNativeCommandUseErrorActionPreference = $false }
$root = Split-Path -Parent $MyInvocation.MyCommand.Path

& "$root\start-windows.ps1" `
  -ConfigFile 'local-config-training.ps1' `
  -ApiPort 3200 `
  -WebPort 5373 `
  -Label 'LGERP TRAINING ENVIRONMENT' `
  -BannerColour 'Magenta'
