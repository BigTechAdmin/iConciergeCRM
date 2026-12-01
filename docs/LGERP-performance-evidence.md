# LGERP, measured response times

Requirements list v0.1, Release 1, module M03: WF-H4 (common staff transactions under 3 seconds at 500 employees and 150 concurrent users) and BR-E10 (the portal calendar under 3 seconds at the 95th percentile, a peak registration day load test, and monthly reporting). Delivered in build `m05-2026-11-01a`.

## The test

`db/workforceload.js` builds a database with **500 employees**, each with their own sign-in, and starts LGERP as a council runs it. Then, for 122 seconds:

- **150 staff work at once**: opening My Workspace, reading and filling in timesheets, reading payslips, asking for leave, working the approvals inbox, using the service request register, searching customers and properties, opening rates assessments and looking at the venue calendar.
- **100 residents at once** open the venue booking calendar in the resident portal, which is what a registration opening day looks like.

Each simulated person waits about 1.5 seconds between actions, several times busier than a person reading a screen, so the result errs on the slow side.

## The result

Target: the 95th percentile under 3 seconds for every transaction.

| Transaction | Requests | Per second | Median | 95th percentile | 99th percentile | Slowest | Errors | Refused | Within target |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| Approvals: the inbox | 969 | 7.9 | 17 ms | 76 ms | 126 ms | 256 ms | 0 | 0 | Yes |
| Customers: search | 1027 | 8.4 | 18 ms | 78 ms | 125 ms | 345 ms | 0 | 0 | Yes |
| Leave: requesting leave | 907 | 7.4 | 22 ms | 127 ms | 193 ms | 291 ms | 0 | 0 | Yes |
| My Workspace: entering time | 911 | 7.5 | 29 ms | 180 ms | 273 ms | 342 ms | 0 | 0 | Yes |
| My Workspace: my payslips | 908 | 7.4 | 17 ms | 87 ms | 141 ms | 177 ms | 0 | 0 | Yes |
| My Workspace: my timesheets | 925 | 7.6 | 18 ms | 96 ms | 149 ms | 243 ms | 0 | 0 | Yes |
| My Workspace: opening it | 945 | 7.7 | 26 ms | 159 ms | 241 ms | 450 ms | 0 | 0 | Yes |
| Properties: the register | 1014 | 8.3 | 16 ms | 73 ms | 185 ms | 275 ms | 0 | 0 | Yes |
| Rates: opening an assessment | 986 | 8.1 | 64 ms | 321 ms | 475 ms | 533 ms | 0 | 0 | Yes |
| Resident portal: venue booking calendar | 7863 | 64.3 | 15 ms | 76 ms | 127 ms | 383 ms | 0 | 0 | Yes |
| Service requests: opening one | 1036 | 8.5 | 61 ms | 311 ms | 426 ms | 555 ms | 0 | 0 | Yes |
| Service requests: the register | 1031 | 8.4 | 43 ms | 117 ms | 147 ms | 328 ms | 0 | 0 | Yes |
| Venues: the bookings calendar | 964 | 7.9 | 32 ms | 167 ms | 270 ms | 478 ms | 0 | 0 | Yes |
| **All** | **19486** | **159.4** | **22 ms** | **129 ms** | **275 ms** | **555 ms** | **0** | **0** | **Yes** |

"Errors" are failures or server faults; "Refused" are requests the API turned away. There were none of either. Measured on 2 processor cores (Intel(R) Xeon(R) Processor @ 2.80GHz), 8 GB memory, Node v22.23.4, PostgreSQL on the same machine, which is a small machine: a council's production server would normally be larger.

## Every month, from real use

Every request LGERP answers is timed and kept by the hour in the council's own database. **Administration, System Health, Response times** shows a month at a time:

- the named transactions (the staff ones above, and the resident portal calendar), each with its median, 95th percentile and share within 3 seconds, and whether it met the target;
- the slowest routes in the month, so nothing slow hides behind the list;
- **Monthly report**, a document to keep or send.

During the test above, System Health recorded the same requests, and reported the portal calendar's 95th percentile on the server at 25 ms or under.

## Repeating it

```
DATABASE_URL=postgres://postgres:...@localhost:5432/postgres \
  EMPLOYEES=500 USERS=150 RESIDENTS=100 SECONDS=120 node db/workforceload.js
```

It uses its own throwaway database and removes it afterwards. Before a council's go-live it is run on the council's own server, with the council's numbers.

## Related

`SCALING.md` holds the volume tests (100,000 residents and 250,000 requests) and the capacity notes.
