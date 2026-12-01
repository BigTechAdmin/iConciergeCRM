# Load test at 150,000 assessments (ML-40)

How it was measured: db/loadtest150k.js builds a throwaway database with
150,000 rate assessments and their properties, about 105,000 customers and
225,000 service requests, runs the levy over every assessment, then starts the
API as production does and runs a mixed load of staff and resident request
streams for 60 seconds. Each stream sends its next request the moment the last
one returns, so 20 streams is far heavier than 20 people: it is closer to a
council of several hundred staff at their busiest.

The targets are the 95th percentile response time: 1.5 seconds for a register
or list, 1 second for a single record or a resident screen, 0.8 seconds for an
address typeahead, and the levy run within a minute for every 10,000
assessments.

The machine is the build machine: 2 cores, 8 GB, with the API and the database
on the same machine. A council's production servers are larger and separate,
so these figures are a floor, not a promise. Run it again on the production
servers before go live:

    cd db
    DATABASE_URL=postgres://.../postgres node loadtest150k.js
    STAFF=20 RESIDENTS=60 DATABASE_URL=... node loadtest150k.js

What the first run found: finding an assessment by part of its number took
3.2 seconds at the 95th percentile under heavy load, because the number had no
search index. Build 13e adds one (migration 0472). The runs below are with it.

## Normal heavy load: 20 staff and 60 resident streams

Build crm-2026-11-13e, run 2026-11-13 03:50 UTC, 5 minutes in all.
Machine: 2 cores (Intel(R) Xeon(R) Processor @ 2.10GHz), 8 GB memory, Linux 6.18.44-fc-v445. API and database on the same machine.

Database: 150,010 assessments, 105,014 customers, 225,040 service requests.
Load: 20 staff and 60 resident request streams for 60 seconds (each stream sends its next request as soon as the last returns, so this is far heavier than the same number of people).

### Levy run

71 seconds over every assessment, against a target of 900 seconds: met.

### Response times (milliseconds)

| Endpoint | Requests | Median | 95th percentile | Target (95th) | Errors | Result |
|---|---|---|---|---|---|---|
| resident: my requests | 4479 | 285 | 424 | 1000 | 0 | Met |
| staff: assessment by number | 736 | 263 | 410 | 1000 | 0 | Met |
| staff: address typeahead | 736 | 255 | 391 | 800 | 0 | Met |
| staff: assessment register (filtered) | 736 | 260 | 373 | 1500 | 0 | Met |
| resident: my properties | 4478 | 217 | 343 | 1000 | 0 | Met |
| staff: property register | 739 | 214 | 329 | 1500 | 0 | Met |
| staff: service request list | 739 | 215 | 321 | 1500 | 0 | Met |
| resident: address typeahead | 4497 | 174 | 299 | 800 | 0 | Met |
| staff: customer register (filtered) | 728 | 200 | 297 | 1500 | 0 | Met |
| staff: my open requests | 736 | 155 | 247 | 1500 | 0 | Met |
| resident: account | 4489 | 87 | 149 | 1000 | 0 | Met |

23093 requests at 383.7 a second, 0 errors.

**Every target was met.**

Production will differ: a separate database server, the council's own network and its real data. Run this again on the production servers before go live (see SCALING.md).

## Very heavy load: 40 staff and 120 resident streams

Build crm-2026-11-13e, run 2026-11-13 03:46 UTC, 4.9 minutes in all.
Machine: 2 cores (Intel(R) Xeon(R) Processor @ 2.10GHz), 8 GB memory, Linux 6.18.44-fc-v445. API and database on the same machine.

Database: 150,010 assessments, 105,014 customers, 225,040 service requests.
Load: 40 staff and 120 resident request streams for 60 seconds (each stream sends its next request as soon as the last returns, so this is far heavier than the same number of people).

### Levy run

68.6 seconds over every assessment, against a target of 900 seconds: met.

### Response times (milliseconds)

| Endpoint | Requests | Median | 95th percentile | Target (95th) | Errors | Result |
|---|---|---|---|---|---|---|
| resident: my requests | 4692 | 547 | 920 | 1000 | 0 | Met |
| staff: address typeahead | 760 | 608 | 869 | 800 | 0 | Not met |
| staff: assessment by number | 760 | 496 | 730 | 1000 | 0 | Met |
| resident: my properties | 4674 | 408 | 695 | 1000 | 0 | Met |
| staff: property register | 770 | 411 | 695 | 1500 | 0 | Met |
| staff: service request list | 760 | 454 | 619 | 1500 | 0 | Met |
| resident: address typeahead | 4680 | 302 | 597 | 800 | 0 | Met |
| staff: assessment register (filtered) | 760 | 477 | 557 | 1500 | 0 | Met |
| staff: customer register (filtered) | 764 | 355 | 552 | 1500 | 0 | Met |
| staff: my open requests | 760 | 267 | 461 | 1500 | 0 | Met |
| resident: account | 4661 | 140 | 275 | 1000 | 0 | Met |

24041 requests at 399.3 a second, 0 errors.

**Not every target was met.**

Production will differ: a separate database server, the council's own network and its real data. Run this again on the production servers before go live (see SCALING.md).

At twice the load, on two cores shared by the API and the database, one target
is missed by a small margin (the staff address typeahead, 869 against 800
milliseconds). Everything else, including the levy run, is within target, with
no errors.
