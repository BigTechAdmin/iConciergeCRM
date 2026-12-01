# LGERP, card payments on the bank's own page

Requirements list v0.1, Release 1, module M03, BR-14 (hosted card entry and PCI scope). Delivered in build `m05-2026-11-01a`.

## What changed

A council banking with the Commonwealth Bank can now choose **BPOINT payment page** under Administration, Payment gateways. With it, no card number or security code ever reaches LGERP:

- **Staff screens** that take a card (permits, building and planning, venue hire) show no card fields. The officer presses the screen's usual pay button and the bank's page opens over the screen.
- **The resident app's** pay screens (rates, permits, development applications, animals, orders, food premises, penalty notices, venue bookings and debtor accounts) do the same.
- The card is typed on **BPOINT's own page, in a frame on BPOINT's address**. The browser keeps it apart from LGERP's page, so LGERP's code cannot read it.
- When the bank has finished, it sends the browser back to LGERP with a key. LGERP then asks BPOINT, server to server and with the council's merchant credential, what happened to that key. It accepts the answer only if it names this payment's reference and this exact amount. Then the screen posts the receipt exactly as it always has.
- **One approval posts one receipt.** The same approval used twice is refused.
- **Refunds** go back through BPOINT against the original transaction number, and are recorded only once BPOINT has accepted them. Server-post BPOINT and PayWay refunds now go through the bank in the same way. A NAB Transact refund is still made in NAB Transact, because NAB requires the original card details, which LGERP never holds.

The existing **BPOINT** (server-post) gateway stays available, unchanged, for a council that has not moved yet.

## Setting it up

1. Administration, **Payment gateways**, add **BPOINT payment page**.
2. Enter the BPOINT API username, merchant number and password (stored encrypted), and **this council's web address for LGERP**. This is the https address staff and residents use to reach LGERP's server, because BPOINT sends the browser back to it after the card.
3. Leave it in **test mode** first. In test mode LGERP plays the bank's page itself, marked in red as a test, so staff can rehearse the whole journey with no bank and no money.
4. With the council's BPOINT test merchant, switch to live with BPOINT's test mode ticked, and take a few payments and a refund. This is the sandbox step every gateway needs before go-live, and it is where the field names are confirmed against the council's own facility.
5. Make it the default gateway.

## PCI DSS scope

With BPOINT payment page, a council taking card-not-present payments through LGERP is in the scope of **PCI DSS SAQ A** rather than SAQ D. The council completes the SAQ with its acquirer (the Commonwealth Bank) every year. LGERP's part of the SAQ A answers:

| SAQ A topic | How LGERP meets it |
| --- | --- |
| All processing of card data is outsourced to a PCI DSS compliant service provider | The card goes only to BPOINT's page. LGERP's server, database, logs and backups never receive it, and LGERP refuses a card number sent to it for this gateway |
| The payment page is delivered by the service provider | BPOINT's page is loaded straight from BPOINT, in a frame, for a single-use key |
| No electronic storage of card data | LGERP stores the card type and the last four digits from BPOINT's answer, and nothing else |
| Scripts on the page that frames the payment page are authorised and their integrity is assured (PCI DSS 6.4.3 and 11.6.1) | The staff app and the resident app are served from the council's own LGERP server as a fixed, verified package: every file is checked against the release manifest (System Health), no third-party scripts are loaded, and the pages carry a Content Security Policy |
| Vendor default accounts and passwords changed; access restricted | The council's own responsibility for its LGERP server, as for any server (see the Essential Eight document) |

Counter payments taken on an EFTPOS terminal stay outside LGERP and are recorded against the terminal receipt, as before.

## Where it lives

| | |
| --- | --- |
| Migration | `0340_hosted_card_entry.sql` (an approval is used once) |
| API | `payments/gateway.bpoint-hosted.ts`, `gateway.service.ts` (`authoriseHosted`), `gateway-callback.controller.ts` (the return page and the test-mode page), `payments.service.ts` (refunds through the bank), `payments/card-entry.controller.ts` |
| Staff app | `HostedCheckout.tsx`, `CardFields.tsx`, `api.ts` |
| Resident app | `components/HostedCheckout.tsx`, `api/client.ts`, the nine pay screens |
| Tests | `db/bpointhostedtest.js` (against a server that speaks BPOINT's AuthKey format), `db/gatewaytest.js` |
