# Compliance register (build 56, remediation plan REG-01 and section 8)

One row per obligation the product helps a council meet. The product does not make a council compliant; each row says where the obligation comes from, what the product does about it, how that is tested, and who has to sign it off. A row with no sign-off is not compliant, whatever the code does. NSW first, as the plan proposes. Every other state is **not yet assessed**, even where a state pack exists.

Columns: **Source** is the authority to check (not a legal opinion). **Owner** is the role that signs off. **Status**: Implemented and tested / Partly implemented / Specification needed / Not assessed.

## Finance and rating (NSW)

| Obligation | Source | Product | Tests | Owner | Status | Sign-off |
|---|---|---|---|---|---|---|
| Rate peg applied to general income | IPART determination for the rating year; Local Government Act 1993 | Rate peg in rates setup; SS1 reconciliation | ratestest and statutory finance suites | Rates practitioner | Implemented and tested | |
| Permissible income including special variations, catch-up and valuation adjustments | IPART guidelines; OLG Rating and Revenue Raising Manual | Not built | None | Rates practitioner | Specification needed (see below) | |
| Minimum, base and ad valorem rates; categories and sub-categories | Local Government Act 1993 Chapter 15 | Rates module | ratestest | Rates practitioner | Implemented and tested | |
| Pensioner concessions and government subsidy | Local Government Act 1993; OLG guidance | Rates rebates | ratestest | Rates practitioner | Implemented and tested | |
| Interest on overdue rates at the maximum rate | OLG annual determination | Interest runs and holds | ratestest, thirteennovtest | Rates practitioner | Implemented and tested | |
| Section 603 certificates | Local Government Act 1993 s603 | Certificates module | certificate suites | Rates practitioner | Implemented and tested | |
| Sale of land for unpaid rates (s713) | Local Government Act 1993 s713 | Debt recovery workflow | recovery suites | Rates practitioner | Partly implemented | |
| Capital grant recognition | AASB 1058, AASB 15 | Liability until spent; recognition entries | grants suites | Council accountant | Implemented; review needed | |
| Special purpose statements by fund | OLG Code of Accounting Practice | Fund on journals, AP lines and credit notes; SPFS | statutory reports, mlr56 | Council accountant | Implemented and tested | |
| GST and BAS | A New Tax System (GST) Act; ATO | GST on lines; BAS worksheet | finance suites | Council accountant | Implemented and tested | |
| Rounding of money | Council accounting policy | One rule, half away from zero to the cent | mlr56 | Council accountant | Implemented; policy to confirm | |
| Procurement thresholds and delegations | Local Government Act 1993 s55; council delegations | Delegations, approval paths, self-approval refused | procurement and approvals suites | Procurement manager | Implemented and tested | |

### What the permissible income specification must give us (RAT-01)

Before any code is written, a rates practitioner supplies, in writing: the formula for permissible general income for the rating year; how a special variation (one year and multi-year, cumulative or temporary) is applied; catch-up and excess amounts carried between years; valuation-related adjustments and how supplementary valuations affect the calculation; which incomes are inside and outside general income; the rounding at each step; the effective dates; and at least three worked reference cases with expected results to the cent, one of them a council with a special variation.

## Payroll

| Obligation | Source | Product | Tests | Owner | Status | Sign-off |
|---|---|---|---|---|---|---|
| Single Touch Payroll Phase 2 | ATO STP Phase 2 business implementation guide | Events prepared; lodgement recorded by a named officer with the ATO receipt | stptest, stplodgetest | Payroll manager; ATO through a sending service provider | Partly implemented (no direct ATO channel) | |
| Award interpretation | Local Government (State) Award | Award engine with award packs | payroll suites | Payroll specialist | Implemented; parallel runs needed | |
| Superannuation guarantee | Superannuation Guarantee (Administration) Act | Super calculation and contractor super | payroll suites | Payroll specialist | Implemented; parallel runs needed | |

## Privacy, records and information access (NSW)

| Obligation | Source | Product | Tests | Owner | Status | Sign-off |
|---|---|---|---|---|---|---|
| Collection, use and disclosure of personal information | Privacy and Personal Information Protection Act 1998 | Resident sees only their own information; erasure plan; access logs | privacy and resident boundary suites | Privacy officer | Implemented; privacy impact assessment needed | |
| Mandatory notification of data breaches | PPIP Act Part 6A | Breach register and statements | privacy suites | Privacy officer | Implemented and tested | |
| Records retention and disposal | State Records Act 1998; GA39 | Disposal schedules, legal holds | disposal suites | Records manager | Implemented and tested | |
| Access to information | GIPA Act 2009 | GIPA register | GIPA suites | Right to information officer | Implemented and tested | |

## Security and accessibility

| Obligation | Source | Product | Tests | Owner | Status | Sign-off |
|---|---|---|---|---|---|---|
| Accessibility | WCAG 2.2 AA | ACCESSIBILITY.md (earlier build); screens changed in builds 55 and 56 checked | accessibility suites | BTC; council accessibility lead | Re-audit needed | |
| Payment card data | PCI DSS (scope by gateway) | Hosted payment pages, so card data does not reach the system | payment suites | Council finance; gateway | Scope assessment needed | |
| Information security | ISO/IEC 27001 (BTC), Essential Eight (council) | Transport, session, secret and permission controls (REMEDIATION-STATUS-56.md) | mlr56, securitytest, hardeningtest | BTC ISMS Lead | Aligned; no certification claimed for the product | |

## Other states

VIC, QLD, SA, WA, TAS, NT and ACT: **not assessed**. A state pack existing in the product is not an assessment.
