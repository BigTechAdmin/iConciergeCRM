# Single Touch Payroll lodged through to the ATO (WP08.03, WP08.20)

Migration 0435. Test: `db/stplodgetest.js`. Screen: **Payroll → STP**, the "Lodging through to the ATO" panel and **Lodge with the ATO** on each pay event.

## What happens

1. A pay run is approved and its STP Phase 2 pay event prepared, as before.
2. The payer's nominated person opens **Lodge with the ATO**, chooses a submit (the pay event), an update (corrected year-to-date figures) or a full file replacement, and makes the declaration in its exact words: *"I declare that the information in this pay event is true and correct, and that I am authorised by the payer to make this declaration."* Nothing is sent without it, and who made it and when is recorded.
3. LGERP builds the payer record (PAYEVNT.0004 2020) and one payee record per employee (PAYEVNTEMP.0004 2020), with the Phase 2 disaggregated gross, tax treatment code, income type and employment basis, and a Submission Id that LGERP generates (the ATO's rule; it is not a receipt and is never shown as one).
4. The message is signed with BTC's machine credential and sent over the ATO's Standard Business Reporting channel (SBR2, ebMS3 with WS-Security), after a token from the ATO's security token service when one is configured.
5. The ATO's answer is recorded as it came: a receipt; a partial rejection naming the payees (fix them and send an update); a rejection with the ATO's words; or, if the channel could not be reached, a failed send that can be sent again with the same Submission Id.

**Only a receipt from production marks the pay event lodged**, and the receipt column holds what the ATO sent back. A lodgement to the ATO's test environment (EVTE) is recorded but never marks a pay event lodged. A rejected update never undoes a receipt already held. Lodging through the council's own channel and recording the receipt (migration 0251) is still there for any council not using this.

## Before it can be used

Production stays shut until each of these is done and recorded on the panel:

- **BTC is registered as a digital service provider** with the ATO, and enters its **software ID** from Online services for DSPs.
- **BTC's machine credential** is loaded, either the keystore file the ATO issues through Relationship Authorisation Manager (with its password) or a certificate and key as PEM. It is sealed in the database with the same encryption as every other credential, never shown again, and its expiry is watched.
- **The council notifies the ATO**, in Online services for business, that BTC's software (by its software ID) lodges for it, and records the date.
- **The ATO's endpoints** for EVTE and then production are entered, from the ATO's Service Registry.
- **BTC passes the ATO's conformance testing** for STP Phase 2 in EVTE; the date and the ATO's reference are entered, and only then can production be chosen.

The message layout follows the ATO's published PAYEVNT.0004 2020 package (Business Implementation Guide and message structure tables) and the ebMS3 guide. Every element name sits in one file (`apps/api/src/stp/sbr/payevnt.ts`) and the envelope in another (`sbr/ebms.ts`), so anything the conformance run turns up is corrected once, in one place.

## Payee details

Phase 2 asks for each payee's full tax file number, date of birth and home address. The home address is now on the employee record (Payroll → Employee payroll details). A pay event with a payee missing any of these is refused, naming the payee, before anything is built.

## Tax file numbers

The full message is rebuilt each time it is sent and checked against the fingerprint taken at the declaration; if a record changed after the declaration, the send stops and the declaration has to be made again. Only a copy with every TFN masked is stored, so no TFN is kept in the lodgement table or its audit trail. A scrambled test copy removes the stored copies altogether.

## Proven by the test

`db/stplodgetest.js` runs a stand-in for the ATO on the test machine that checks the XML signature against the credential, recomputes every digest (timestamp, Messaging header, body and each attachment), reads the action and Submission Id, and checks each TFN; then answers with a receipt, a partial rejection, a rejection or a server error. What it cannot prove is that the ATO accepts the message. That is BTC's conformance run in EVTE.
