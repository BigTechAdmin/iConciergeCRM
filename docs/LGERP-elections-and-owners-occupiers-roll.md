# Elections: the owners and occupiers roll, eligibility claims and nominations

Requirements list v0.1, Release 2, M06 WP01.31. Delivered in build `m06-2026-11-01b`.

**Council Meetings > Elections** holds what the council does for a local government election.

## The election

An election has its election day, the day the roll closes (before election day), the nomination period, the candidate deposit, and its wards with the vacancies in each.

## Eligibility claims

A person not enrolled for the district as a resident can claim to be on the owners and occupiers roll as an owner or an occupier of rateable property, or as a body corporate's nominee. The officer receives the claim (property, basis, claimant, postal address; the body corporate for a nominee; the lease end for an occupier), then accepts it or rejects it with a reason. A claim on a property that is not rateable cannot be accepted. An accepted claim ceases, with a reason, when its basis ends.

## The roll

The roll is produced as at the day it closes, from accepted claims received by then. An entry is left off, with the reason shown, when the claim had ceased, the property is not rateable, an owner claimant linked to a customer is no longer a current owner of the property, an occupier's lease ended before the roll closed, or a body corporate has already nominated two electors for that property.

The roll is handed to the Electoral Commission as a CSV file. Its layout (name, basis, body corporate, property number and address, postal address, claim number and the close of roll) is proposed for the Commission to confirm. Nothing is sent from LGERP.

## Candidate nominations

A nomination is received for a ward only within the nomination period. It records the deposit and receipt and whether the candidate's eligibility has been checked. It can be accepted only once the full deposit is paid and eligibility is confirmed, and can be rejected or withdrawn with a reason. After nominations close, each ward shows its outcome: elected unopposed (accepted candidates no more than the vacancies), contested (a poll is needed), or no candidates.

## Privacy

Claimants' names and addresses are personal information. On erasure they are cleared from the claim and a live claim ceases; that a claim was made and decided stays as the record of the roll. Candidates are a matter of public record once nominations close.

## Where it lives

| | |
| --- | --- |
| Migration | `0370_local_government_elections.sql` |
| API | `api/governance/elections` (`governance/elections.service.ts`, `.controller.ts`); governance view and edit permissions |
| Screens | Council Meetings, Elections |
| Tests | `db/electionstest.js` |
