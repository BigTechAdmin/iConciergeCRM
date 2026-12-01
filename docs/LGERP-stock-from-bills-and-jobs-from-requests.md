# Stock from supplier bills, and jobs from requests (M15 and M16, first part)

Migration 0394. Test: `db/jobstocktest.js`. Screens: Stores, Stock Trial Balance; a service request's Jobs tab; Job Costing, Field Records and Cost by Request and Officer.

## Bills coded to a stock account

A ledger account can be designated as a stock account, with the stock item and location it holds: the bulk fuel account and the diesel in the depot tank, for example. Designating needs `stores.config`.

A supplier bill line coded to a designated account is received into stock:

- the quantity on the line (litres, say), which the line must give;
- at the line's cost, before GST;
- into the item and location the account holds.

The bill's journal already debits the stock account, so the store and the ledger move together. The receipt records the bill it came from. A line that names a stock item and gives a quantity is received the same way.

## The stock trial balance

For any date: the quantity and value of every item at every location, from the movement ledger, with the average cost, the total, and the inventory account's balance beside it with the difference.

## Jobs raised from requests

From a service request's Jobs tab, an officer raises a works job. The job carries:

- the request it came from;
- the request type;
- the property;
- the responsible officer (the request's officer unless another is named).

The request lists its jobs with their status, officer and cost, and the total. This is staff only; nothing about jobs is shown to the resident.

A job's cost is everything the general ledger holds against it and the work orders and activities under it.

## What jobs cost

A report of job costs, summarised by request type, by originating request, by asset, or by responsible officer, with the job numbers in each group.

## An external CAR system

A customer action request system outside LGERP can raise a job and read it back, through the integration API with an integration client given `jobs.edit`:

- **raise**: the CAR system's name, its request number, what the request is for, and optionally the location, request type and responsible officer. Sending the same request again returns the job already raised rather than a second one.
- **read back**: the job, its status, completion date and cost, by the CAR system's name and number.

## Photographs from the field

The Field Records screen is built for a phone: one column and large controls. A crew picks an open job and:

- takes a photograph with the camera; it goes on the job's file, with a caption, where it was taken (the device's location and its accuracy) and when;
- writes a note, also with where and when.

The job shows its photographs and notes, newest first. The job's file holds the photographs like any other document, filed under the job register for the records manager to classify.
