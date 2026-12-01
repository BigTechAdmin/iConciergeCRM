# The live OpenText Content Manager connector

**Administration, EDRMS, Content Manager (live).** Build Specification BTC-SPEC-CRM-001, CRM-11.

> ### The short version
> A document filed in iConciergeCRM (a letter sent from a request, a photo, a scanned form) is
> created as a record in the council's Content Manager **by iConciergeCRM itself**, through the
> Content Manager Service API. It goes in with its document, its metadata, its classification
> and its security level, into the container for the customer, property, request or complaint
> it belongs to. Content Manager's record number comes straight back and is shown on the item.
>
> If Content Manager cannot be reached, the document waits and is tried again, and every try is
> on the screen. After the last try it goes to the drop folder (EDRMS.md) if one is set up, or
> waits on the work list for a person. **Nothing is ever dropped.**

---

## What the administrator sets up

**1. The address, in the environment file.** In `local-config.ps1` (see SETTINGS-REFERENCE.txt):

```
$env:CM_SERVICEAPI_URL = 'https://cm01.council.nsw.gov.au/ContentManager/ServiceAPI'
```

It is not typed on a screen, for the same reason the drop folder's path is not: the connector
calls it unattended with a stored credential, and an address typed in a browser would be a way
into the council's network. It must be `https://`. Restart the API after setting it.

If the council's Content Manager uses a certificate from the council's own certificate
authority, set `NODE_EXTRA_CA_CERTS` to that authority's `.pem` file as well.

**2. A Content Manager service account.** A Content Manager user (location) for iConciergeCRM,
that may:

- create records in each record type you map below, and in their containers;
- create the container record types you choose (for example *Customer File*), if you use a
  container for each item;
- search, and read the records and documents staff should see in the Related documents panel.

Its user name and password are typed on the screen and stored sealed; they are never shown
again. A council that signs in to the Service API with tokens from OpenText Directory Services
or ADFS chooses **A token** instead.

**3. The mappings.** For customer, property, service request and complaint documents, and a
default for everything else:

| Setting | What it is |
|---|---|
| Record type | The Content Manager record type, for example *Document*. A document whose own record type was decided when it was filed keeps that one. |
| Classification | Optional. Sent as the record's classification. |
| Security level | For ordinary documents. A document marked confidential (or anything other than an ordinary council document) uses the **access mapping** on the Settings tab instead, and **waits** until its marking is mapped, so it never arrives with Content Manager's default access. |
| Container | None; one fixed container (by record number); or a container made once for each customer, property, request or complaint, of the record type you name. |
| Additional fields | Content Manager field names filled from a fixed list: customer number and name, property number and address, request or complaint number, document date and type, register, disposal class, author, title, and the capture reference. |

**4. Test, then switch on.** *Test the connection* proves the address, the credential and the
search, and creates nothing. *Switch on here* binds the connector to this environment and this
database (see below). *Queue documents filed before* puts documents that were filed before the
connector was on onto the same queue.

---

## What happens to a document

1. It is filed and described as a record, and queued, exactly as for the drop folder.
2. Within a minute, the connector works out which customer, property, request or complaint it
   belongs to, finds or makes that item's container, and creates the record with the document
   attached, in **one** request: the record and its document arrive together or not at all.
3. Custody passes to Content Manager on the record number it returned, in the same single place
   custody always passes. From then on iConciergeCRM stops proposing the document for disposal,
   as it does for the drop folder.
4. The record number is shown on the item, in **Related documents in Content Manager**.

**When it goes wrong.** Each try waits twice as long as the last (2, 4, 8 minutes, at most six
hours). After the last try (six by default) the document goes to the drop folder if fallback is
on and a drop folder is set up; otherwise it is marked **failed** with the reason, first on the
work list, with *Try again*. Every call, and what came back, is listed under *Recent calls*.

**Never twice.** A record number Content Manager returned is written down before custody is
taken, so a database that fails at that moment cannot cause the record to be created again. A
try after a timeout first searches Content Manager for the document's capture reference (its
external reference), in case Content Manager made the record and only its reply was lost.

**Only where it was switched on.** The connector remembers which environment and which database
switched it on. A test copy restored from production sends nothing until somebody switches it on
again there, which stops the council's documents going into production's Content Manager a
second time. The address comes from the environment file, so a test server points at the
council's Content Manager test instance.

---

## Related documents, on the customer, property, request and complaint screens

The documents iConciergeCRM has sent for that item, with their record numbers, and a live search
of the item's Content Manager container (and by title across Content Manager). Records at a
security level not listed under *Security levels every officer may see* are shown only to
records officers and administrators; everyone else is told how many were left out. A record
opens through iConciergeCRM, which checks its security level again, or in Content Manager's own
web client when its address is set.

---

## Before go-live: the acceptance test on the council's Content Manager test instance

iConciergeCRM's half has been proved against a stand-in for the Service API (db/cmlivetest.js,
db/cm-mock.js): the mapping, containers, metadata, the document byte for byte, custody,
retries, a lost reply, fallback, security levels and the binding. **It has not yet been run
against a real Content Manager.** The specification's acceptance test is exactly that, and it
needs the council's Content Manager **test** instance and a test service account. On it, check:

1. *Test the connection* answers.
2. Send a letter from a test request. It appears in Content Manager in the right record type,
   classification, security level and container, with the letter as its document, and the
   record number shows on the request.
3. The additional fields arrive. Content Manager versions differ in how an additional field is
   named on a Service API request; if one does not arrive, the field name in the mapping is the
   thing to change.
4. Stop the Service API (or block it) and file another document: it waits, is tried again, and
   is captured once the Service API is back.
5. The external reference search word (*externalId* by default) finds a record by its capture
   reference in your version. If it does not, set the word your version uses.

The requests the connector makes are all in one file, `apps/api/src/edrms/cm-client.ts`, so
anything a council's version spells differently is changed in one place.
