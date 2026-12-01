# Code signing for LGERP

**Status: not signed. This document is the decision, not a record of one already made.**

Who this is for: Gloria, deciding whether Big Technology Consulting Pty Ltd should buy a code
signing certificate, and if so which one. It is written to be sceptical, because the obvious
answer ("sign everything, problem solved") is largely wrong for a zip that contains no
executables, and the recurring cost is real.

Everything dated or priced below was checked in September 2026 and is cited. Prices are in
US dollars as the vendors publish them, before GST and before conversion.

---

## 1. The short version

| | |
|---|---|
| **Would signing have prevented the Defender incident?** | **No.** Not the one that happened. See section 3. |
| **Is there a real problem signing does fix?** | **Yes, one, and it is not the one you think.** Group Policy execution policy. See section 6. |
| **What should we buy?** | **Azure Artifact Signing, Basic tier, about US$120 a year.** Australia became eligible on 23 July 2026. |
| **What should we not buy?** | **An EV certificate.** Microsoft's own documentation now says EV no longer bypasses SmartScreen. It is roughly double the price for a benefit that was withdrawn. |
| **What should we do first, this week, for nothing?** | Send the SHA-256 with every delivery (the build now prints it), and submit each release to Microsoft as a software developer before it goes out. See section 8. |

---

## 2. What actually happened, restated precisely

A council downloaded `LGERP.zip`. Windows Defender classified the **archive** as
`Trojan:Win32/MalUri.A!cl`, severity Severe, and deleted it.

Nothing in it was malicious. The npm package `node-windows`, a dependency of the old service
installer, vendors `winsw.exe` (a wrapper that runs an arbitrary program as a Windows service),
`sudo.exe` and `Sudowin.Common.dll` (a privilege elevation tool). A low prevalence zip containing
that combination is precisely the shape that heuristic exists to catch.

The dependency is gone, service installation was rebuilt on `schtasks`, and `package.sh` now
proves on every build that the archive contains no Windows executable, by file extension and
again by reading the first two bytes of every file for the `MZ` header. That closed the specific
hole.

It did not change the underlying property: **a low prevalence, unsigned archive from a publisher
Windows has never heard of, downloaded by a council, is always one heuristic away from the same
outcome.** The question is whether a certificate changes that. Mostly, it does not.

---

## 3. Whether signing would have prevented it: no

Three reasons, in descending order of how conclusive they are.

**A zip cannot be signed at all.** Authenticode attaches a signature to a file format that has
somewhere to put one, via a subject interface package. There is no such handler for `.zip`.
Microsoft's own answer to a developer asking exactly this is blunt: "The .zip file is unable to be
signed by SignTool"
([Microsoft Q&A](https://learn.microsoft.com/en-us/answers/questions/1339213/signing-zip-files-using-signtool-in-msvs)).
DigiCert's list of signable file types does not include `.zip`
([DigiCert](https://docs.digicert.com/en/software-trust-manager/client-tools/signing-tools/files-supported-for-signing.html)).
So there is no version of this where the file the council downloaded carries our signature.

**The detection was on content, not on provenance.** Defender did not object because it could not
identify the publisher. It objected because it read the archive and found a service wrapper next
to a privilege elevation binary. Signed PowerShell scripts sitting in the same archive would have
changed nothing about that finding, and a certificate does not make a scanner stop reading files.

**Even for a genuine executable, the reputation benefit is smaller than it was.** Microsoft's
current guidance for Windows app developers states plainly that "EV certificates no longer bypass
SmartScreen. Years ago, signing files with an Extended Validation (EV) code signing certificate
would result in positive SmartScreen reputation by default, but this behavior no longer exists...
Paying a premium for EV solely to avoid SmartScreen warnings is no longer justified." Reputation
now builds organically and "can take several weeks and hundreds of clean installs from a wide
audience"
([Microsoft Learn, SmartScreen reputation for Windows app developers](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation)).

LGERP will never have hundreds of installs from a wide audience. It is a low volume product
delivered offline to a handful of NSW councils. **The reputation mechanism that signing feeds is
one this product structurally cannot satisfy.** Anyone who tells you a certificate will stop
SmartScreen warnings for a product with our distribution model is selling certificates.

If you take one thing from this document: **we did the right thing by removing the binaries. That
was the fix. A certificate would not have been.**

---

## 4. What can actually be signed in our payload

`LGERP.zip` is roughly 16 MB of: PowerShell scripts, `.bat` launchers, JavaScript (including a
vendored `node_modules`), SQL, JSON, Markdown and images. No `.exe`, no `.dll`, no `.node`.

| Artefact | Signable? | Worth signing? |
|---|---|---|
| `LGERP.zip` itself | **No.** No Authenticode handler for zip. | n/a |
| 17 `.ps1` scripts (the 16 Windows scripts, plus `db\pslogic.ps1`) | **Yes.** Signature goes in a trailing comment block. | **Yes. This is the one that matters.** |
| 18 `.bat` launchers | **No.** `cmd.exe` has no signature concept. | n/a |
| JavaScript, SQL, JSON | **No.** Windows does not check signatures on these. | n/a |
| `node_modules` | No, and it must stay that way. | n/a |

So the entire addressable surface is the PowerShell. That is a much smaller prize than "sign the
product", and it is worth being honest about that before spending money.

There is one alternative worth naming and dismissing: we could wrap the delivery in a signed
self extracting `.exe`, or a signed `.msi` or `.msix`. All three would give us a signed artefact
the council downloads. All three also put an executable back in the delivery, which is the exact
thing we removed after the incident, and an installer package would have no prevalence either.
**Do not do this.** The no executables rule is worth more than a signature.

---

## 5. What exists to buy, and what it costs

### The rule that changed everything: keys must live in hardware

Since **1 June 2023** the CA/Browser Forum has required the private key for **every** publicly
trusted code signing certificate, standard OV as well as EV, to be generated and held on hardware
meeting FIPS 140-2 Level 2 or Common Criteria EAL 4+, either a USB token shipped to you or a cloud
HSM. This used to apply only to EV. It now applies to all of them
([Entrust](https://www.entrust.com/blog/2022/09/ca-browser-forum-updates-requirements-for-code-signing-certificate-private-keys),
[SSL.com](https://www.ssl.com/faqs/which-code-signing-certificate-do-i-need-ev-ov/)).

Practically, for us: **there will never be a signing key on the Linux box that builds LGERP.zip.**
Signing has to happen somewhere that can reach the token or the HSM. That is why the build step
described in section 9 delegates to a command rather than calling a signing tool directly.

### The three options

| Option | Price | Key storage | Australia eligible? |
|---|---|---|---|
| **Azure Artifact Signing, Basic** | **US$9.99/month**, 5,000 signatures included, US$0.005 each after ([Microsoft](https://azure.microsoft.com/en-us/products/artifact-signing)) | Microsoft's HSM. Nothing to lose or post. | **Yes, since 23 July 2026** |
| **OV certificate** (Sectigo, Comodo) | About **US$219 to US$226/year** through resellers; Sectigo direct is far higher, from US$536.25/year on a five year OV term ([SSL Dragon](https://www.ssldragon.com/ssl-certificates/code-signing/), [CodeSignCert](https://codesigncert.com/blog/code-signing-certificate-cost), [Sectigo](https://www.sectigo.com/ssl-certificates-tls/code-signing)) | USB token posted to you, or your own HSM. Sectigo ship a free token each year. | Yes |
| **EV certificate** | About **US$287 to US$297/year** (Sectigo/Comodo), US$685/year (DigiCert) ([SSL Dragon](https://www.ssldragon.com/ssl-certificates/code-signing/)) | USB token. | Yes |

DigiCert sits well above the others at about US$400/year OV and US$685/year EV, with a KeyLocker
cloud option. There is no reason to pay it for this product.

### Azure Artifact Signing, in more detail

This is Microsoft's own service, previewed as **Trusted Signing** and renamed **Azure Artifact
Signing** when it reached general availability on **14 January 2026**
([DevClass](https://www.devclass.com/security/2026/01/14/code-signing-windows-apps-may-be-easier-and-more-secure-with-new-azure-artifact-service/4079554)).
Microsoft's own SmartScreen guidance now points developers at it as the recommended route
([Microsoft Learn](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation)).

Three things make it the right shape for us:

- **Price.** About US$120 a year all in, against US$220 to US$300 for a conventional certificate.
- **No token.** There is no USB stick to be posted to Sydney, kept in a drawer, lost, or left
  behind when a laptop is replaced. For a company of our size that is a genuine operational
  saving, not a nicety.
- **Renewal is not an event.** Certificates are minted short lived and timestamped, so signed
  files stay valid after the certificate expires. There is no annual scramble.

Two caveats you should know before committing:

- **Australia is newly supported and only for organisations.** Microsoft's prerequisites list
  public trust certificates as available in the United States, Canada, the EU, the UK,
  **Australia**, New Zealand, Japan, South Korea, Singapore, Switzerland, Norway and Israel, while
  **individual** developers are still restricted to the US and Canada
  ([Microsoft Learn quickstart](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart)).
  Australian organisation support was confirmed by Microsoft on **23 July 2026**. Australian Azure
  *regions* are still not supported for the service itself, so the resource sits in an overseas
  region such as East US, which Microsoft says is on the roadmap with no date
  ([Microsoft Q&A](https://learn.microsoft.com/en-us/answers/questions/5834570/when-will-azure-artifact-signing-support-australia)).
  For signing scripts this is a non issue, but note it before anyone asks where the resource lives.
- **The old three year trading history rule appears to be gone, but confirm it.** Earlier
  documentation required three years of verifiable legal existence. In August 2026 a Microsoft
  moderator stated that at GA "Artifact Signing has country/region onboarding pre-reqs, no minimum
  org age restrictions"
  ([Microsoft Q&A](https://learn.microsoft.com/en-us/answers/questions/5977141/azure-artifact-signing-trusted-signing-is-a-us-llc)).
  If Big Technology Consulting has been registered for three years or more this is moot. If not,
  attempt validation anyway and raise a support ticket if it is refused.

---

## 6. The one real benefit: Group Policy execution policy

This is the part of the case that is actually strong, and it has nothing to do with antivirus.

Sixteen of the eighteen `.bat` launchers start PowerShell with `-ExecutionPolicy Bypass`. On an
unmanaged PC that works, and the scripts run whether they are signed or not. (The other two,
`Install-Service.bat` and `Uninstall-Service.bat`, run `node` directly and never start PowerShell,
so execution policy does not reach them at all. That is worth knowing for the boot-time install
specifically: the scheduled tasks it registers also run `node`, so a council whose SOE sets
`AllSigned` would still be blocked at `Setup.bat` and `Start.bat`, not at the tasks.)

**On a managed PC it may not.** PowerShell's execution policy precedence puts Group Policy above
everything else, and Microsoft's documentation is explicit that "the Group Policy setting overrides
the execution policies set in PowerShell in all scopes", including the `-ExecutionPolicy` parameter
on the command line
([Microsoft Learn, about_Execution_Policies](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_execution_policies?view=powershell-7.6)).

So: **a council whose SOE sets execution policy to `AllSigned` by Group Policy cannot install
LGERP today.** `Setup.bat` will fail, and `-ExecutionPolicy Bypass` will not save it. Locked down
SOEs are common in local government. This is not a hypothetical, it is a procurement blocker
waiting to happen, and unlike the Defender story a certificate genuinely fixes it.

Two honest caveats before you treat this as solved by a purchase:

- **Signing alone does not make `AllSigned` silent.** Under `AllSigned`, a script signed by a
  publisher the machine has not yet classified produces an interactive prompt, "[V] Never run
  [D] Do not run [R] Run once [A] Always run"
  ([Microsoft Learn, about_Signing](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_signing?view=powershell-7.6)).
  Someone has to answer it. For an interactive `Setup.bat` that is fine, an operator presses `A`
  once. For the boot time scheduled task there is nobody at the keyboard, so the council's IT team
  must add Big Technology Consulting to the machine's Trusted Publishers store. That is a
  five minute job for them, but it is a step, and it belongs in the install documentation.
- **Signing every script means every script edit invalidates a signature.** A signed `.ps1` carries
  its signature in a trailing block, and any change to the file breaks it. Signing therefore has to
  be a build step, applied to copies at packaging time, never a thing anyone does by hand. That is
  how it has been built (section 9).

**Should we drop `-ExecutionPolicy Bypass` from the launchers once the scripts are signed?** My
recommendation is **not immediately**. `Bypass` is what makes the product installable on an
unmanaged PC with the default `Restricted` policy, and dropping it would trade a problem some
councils have for a problem every council has. The right sequence is: sign the scripts first, prove
the signed package installs cleanly under `AllSigned` on a test machine, and only then consider
changing the launchers. That decision is not mine to make here in any case, since the `.bat` and
`.ps1` files are owned elsewhere. It should go on the backlog as a dependent item.

---

## 7. What Big Technology Consulting has to provide, and how long it takes

### For Azure Artifact Signing

Microsoft validates the identity from the Azure billing account, so the account's legal name and
address must already match the company exactly before you start. Organisation validation asks for
the legal entity name, a business identifier, a website URL, primary and secondary email addresses,
and the business address. Identity validation can only be completed in the Azure Portal, not from
the CLI. Microsoft states processing takes **1 to 20 business days**, longer if they come back for
more documents
([Microsoft Learn quickstart](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart)).

One developer's published account of going through it reports validation completing in minutes by
email, and the whole setup taking most of a working day, mostly lost to Azure role assignment (the
"Trusted Signing Identity Verifier" role has to be granted before the validation button becomes
active)
([Rick Strahl](https://weblog.west-wind.com/posts/2025/Jul/20/Fighting-through-Setting-up-Microsoft-Trusted-Signing)).
Budget a day, not a fortnight, but do not start it the week a council is waiting.

### For a conventional OV certificate

Sectigo's published validation requirements for an organisation are: verification of legal
existence through a qualified government source, verification of the physical business address
through a government or reliable third party public data source, a verified working business phone
number or email address listed in such a source, a signed subscriber agreement, and a callback
confirmation
([Sectigo](https://www.sectigo.com/knowledge-base/detail/OV-Code-Signing-Validation-for-Organizations-and-Individuals)).

For an Australian Pty Ltd the first two are usually straightforward: ASIC's company register and
[ABN Lookup](https://abr.business.gov.au/) are exactly the kind of government source CAs accept.
**The one that catches small companies is the verifiable public phone listing.** If Big Technology
Consulting's number is not in a public directory the CA can independently check, validation stalls.
The standard remedy is a free D-U-N-S number from Dun and Bradstreet, which takes a few business
days and costs nothing
([SSL.com](https://www.ssl.com/guide/d-u-n-s-numbers-and-business-listings-for-code-signing-certificate-validation/)).
**If you go this route, get the D-U-N-S number before you buy the certificate, not after.**

Issuance after validation is typically 1 to 7 days, with OV around 1 to 3 business days and EV 3 to
7 ([SSL Dragon](https://www.ssldragon.com/ssl-certificates/code-signing/),
[SSL Insights](https://sslinsights.com/sectigo-code-signing-certificate-guide/)).

---

## 8. What else moves the needle, and what it costs

These are worth doing whether or not we ever buy a certificate. Two of the three are free.

**Submit every release to Microsoft as a software developer.** Microsoft's submission portal has a
persona explicitly for "software providers wanting to validate detection of their products". The
file limit is 50 MB and `LGERP.zip` is about 16 MB, so **every release fits comfortably**. Medium
priority submissions get an analyst within a few days; high priority is answered within two hours
and is reserved for genuine emergencies
([Microsoft Security Intelligence](https://www.microsoft.com/en-us/wdsi/filesubmission)).
This is a practical, repeatable, zero cost pre-flight for each release: submit, wait for the clean
determination, then send it to the council. **Do this from the next release onwards.** Had it been
in place, the incident would have been caught by us rather than by the customer.

**Keep signing consistent if we ever start.** Microsoft's developer FAQ is worth quoting because it
sets the right expectation: signing "helps our research team quickly identify the source of a
program and apply previously gained knowledge. In some cases, this might result in your program
being quickly added to the known list. Far less frequently, it adds your digital certificate to a
list of trusted publishers"
([Microsoft Learn, Developer FAQ](https://learn.microsoft.com/en-us/defender-xdr/developer-faq)).
Note the honesty in "far less frequently". Signing makes a dispute faster and better founded. It
does not pre-empt one.

**Send the SHA-256 separately.** Already built, see section 9. Free.

**What will not work.** Publishing to the Microsoft Store removes SmartScreen warnings entirely
because Microsoft re-signs the package, and it is the only route Microsoft describes as
eliminating them. It is also flatly incompatible with LGERP's standing constraint that nothing goes
public. Mentioned only so nobody suggests it later thinking it was overlooked.

---

## 9. What has changed in the build, and what changes when a certificate exists

Two additions to `package.sh`. Nothing else was touched, and no existing assertion was weakened.

### A signing step that is a loud no-op today

Every build now prints which state it is in. With no certificate configured:

```
SIGNING: OFF. No LGERP_SIGN_CMD is set, so the 17 shipped .ps1 files are UNSIGNED.
         This is the expected state until a code-signing certificate exists, and the
         package is still shippable. See CODE-SIGNING.md for what changes when one does.
```

**The day a certificate exists, this is one environment variable, not a rebuild:**

```bash
LGERP_SIGN_CMD="/path/to/sign-one-file" \
LGERP_SIGN_ID="Big Technology Consulting Pty Ltd" \
  bash release-check.sh
```

`LGERP_SIGN_CMD` is run once per file as `$LGERP_SIGN_CMD <path>` and must sign that file in place.
It is a delegated command rather than a hardcoded `signtool` call for the reason in section 5:
the key lives on a token or in an HSM, never on the build machine, so the command is whatever
reaches it. On a Windows signing host that is a one line wrapper around
`Set-AuthenticodeSignature`; with Azure Artifact Signing it is `signtool` with Microsoft's dlib.

What the step does, in order: it asks the **finished archive** which `.ps1` files actually ship, so
that `local-config.ps1`, `local-config-test.ps1` and `local-network.ps1`, which hold database
passwords and signing secrets and are deliberately excluded from the zip, can never be enumerated;
it copies each one into the staging tree and signs the copy, leaving the repository byte for byte
untouched; it then **re-reads each signed file and fails the build if the signature block is not
actually there**; and it fails if the number signed does not equal the number shipped, because a
half signed package is worse than an unsigned one (under `AllSigned` the install stops in the
middle). Only then does it replace the entries in the archive.

That verification is deliberate. A signing step that exits zero having signed nothing would turn
"we are unsigned" into "we believe we are signed", which is the worse of the two states. It is
tested against a signer that exits zero and writes nothing, and it fails the build.

### A detached checksum

The build now writes `LGERP.zip.sha256` beside the archive, in the standard one line format, and
prints a ready to send block of wording for the council.

**What it proves:** that the `LGERP.zip` the council is holding is byte for byte the one we built.
It catches the two things that actually go wrong in this delivery, a download that stopped early
and a mail gateway or file share that rewrote the archive in transit. Both otherwise surface hours
later as a half installed system with no obvious cause.

**What it does not prove:** anything about who built it. It is a hash, not a signature. Anyone who
can replace the zip can replace the `.sha256` file next to it just as easily. **It is only worth
anything if the number reaches the council by a different route from the archive**, which in
practice means typed into an email from you. That is why the build prints the wording rather than
leaving someone to invent it on the day. The recipient is a records officer, not a developer, so
the instruction it prints is a single `Get-FileHash` command and a number to compare, nothing else.

It is one hash of the whole archive, not a hash of every file inside it, deliberately.
`vendor-manifest.json` already covers per file completeness by count and size, and hashing nine
thousand files during Setup would cost a council real time to defend against something a hash
shipped alongside those files cannot defend against anyway.

### Not changed, and needing a decision elsewhere

- The `.bat` launchers still use `-ExecutionPolicy Bypass`. See section 6 for why that should stay
  until a signed package has been tested under `AllSigned`.
- `INSTALL-TEST-PLAN.md` will need a case for installing under a Group Policy `AllSigned` machine,
  including adding the publisher to Trusted Publishers, once signing is switched on.
- `RELEASE.md` should record the SHA-256 alongside each release and note that it must be emailed
  separately from the archive.

---

## 10. Recommendation, ranked by value for money

**1. Free, do it now.** Keep the no executables rule and its two checks. Email the SHA-256 with
every delivery, separately from the file. Submit each release to Microsoft as a software developer
and wait for the clean determination before sending it out. **This is the highest value action on
the list and it costs nothing.** It also directly addresses the incident that happened, which
nothing further down this list does.

**2. About US$120 a year: Azure Artifact Signing, Basic tier.** Buy this. Not because it will stop
Defender, it will not, but because it removes a real procurement blocker: a council with a Group
Policy `AllSigned` SOE cannot install LGERP today. It is the cheapest option, there is no USB token
to manage, renewal is not an event, Microsoft's own SmartScreen guidance recommends it, and
Australia became eligible in July 2026. The build is already wired for it.

**3. About US$220 a year: a Sectigo or Comodo OV certificate through a reseller.** The fallback,
and only if Azure identity validation is refused or an Azure dependency is judged unacceptable. It
does the same job for the `AllSigned` problem, at roughly double the cost, with a USB token to keep
track of and a real annual renewal. Get the free D-U-N-S number first.

**4. About US$290 a year and up: an EV certificate. Do not buy this.** Microsoft's own
documentation says EV no longer grants SmartScreen reputation. What the premium still buys is
kernel mode driver signing, which LGERP will never do. There is no scenario in this product where
EV is worth the difference over OV.

**The thing to resist** is treating a certificate as insurance against the next antivirus deletion.
It is not, and believing it is would be worse than staying unsigned, because it would take the
pressure off the controls that actually work: no executables in the archive, an SBOM, and a
pre-release submission to Microsoft. Buy the certificate for the `AllSigned` problem, which is
real. Keep solving the antivirus problem the way we already solved it.

---

## Sources

- [Microsoft Learn, SmartScreen reputation for Windows app developers](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation)
- [Microsoft Learn, about_Execution_Policies](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_execution_policies?view=powershell-7.6)
- [Microsoft Learn, about_Signing](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_signing?view=powershell-7.6)
- [Microsoft Learn, Azure Artifact Signing quickstart and prerequisites](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart)
- [Microsoft Learn, Defender developer FAQ](https://learn.microsoft.com/en-us/defender-xdr/developer-faq)
- [Microsoft Q&A, signing zip files with SignTool](https://learn.microsoft.com/en-us/answers/questions/1339213/signing-zip-files-using-signtool-in-msvs)
- [Microsoft Q&A, Australian organisation support, 23 July 2026](https://learn.microsoft.com/en-us/answers/questions/5834570/when-will-azure-artifact-signing-support-australia)
- [Microsoft Q&A, organisation age requirement at GA, August 2026](https://learn.microsoft.com/en-us/answers/questions/5977141/azure-artifact-signing-trusted-signing-is-a-us-llc)
- [Microsoft Security Intelligence, submit a file for malware analysis](https://www.microsoft.com/en-us/wdsi/filesubmission)
- [Azure, Artifact Signing product and pricing](https://azure.microsoft.com/en-us/products/artifact-signing)
- [DevClass, Azure Artifact Signing general availability, 14 January 2026](https://www.devclass.com/security/2026/01/14/code-signing-windows-apps-may-be-easier-and-more-secure-with-new-azure-artifact-service/4079554)
- [Rick Strahl, setting up Microsoft Trusted Signing in practice](https://weblog.west-wind.com/posts/2025/Jul/20/Fighting-through-Setting-up-Microsoft-Trusted-Signing)
- [Entrust, CA/Browser Forum private key requirements](https://www.entrust.com/blog/2022/09/ca-browser-forum-updates-requirements-for-code-signing-certificate-private-keys)
- [SSL.com, which code signing certificate do I need, OV or EV](https://www.ssl.com/faqs/which-code-signing-certificate-do-i-need-ev-ov/)
- [SSL.com, D-U-N-S numbers and business listings for validation](https://www.ssl.com/guide/d-u-n-s-numbers-and-business-listings-for-code-signing-certificate-validation/)
- [Sectigo, OV code signing validation for organisations](https://www.sectigo.com/knowledge-base/detail/OV-Code-Signing-Validation-for-Organizations-and-Individuals)
- [Sectigo, code signing certificates](https://www.sectigo.com/ssl-certificates-tls/code-signing)
- [SSL Dragon, code signing certificate comparison and pricing](https://www.ssldragon.com/ssl-certificates/code-signing/)
- [CodeSignCert, what affects the cost of a code signing certificate](https://codesigncert.com/blog/code-signing-certificate-cost)
- [SSL Insights, Sectigo code signing certificate guide 2026](https://sslinsights.com/sectigo-code-signing-certificate-guide/)
- [DigiCert, files supported for signing](https://docs.digicert.com/en/software-trust-manager/client-tools/signing-tools/files-supported-for-signing.html)
- [ABN Lookup, Australian Business Register](https://abr.business.gov.au/)
