# Infringements: user manual

Infringements is the council's register of penalty notices. It covers every notice the council's own officers issue, whether for parking, companion animals, waste and litter, the environment, food and health, or the council's local approvals. Rangers and parking officers use it to write and issue notices. Senior officers use it to decide reviews, withdraw notices, give cautions, accept driver nominations and refer overdue notices for enforcement. Finance staff use it to see what is outstanding and received.

## Getting there

Open **Infringements** in the left-hand menu. It contains:

- **Infringement Dashboard**: headline figures and the work waiting on the council.
- **Penalty Notices**: the register, where you write, open and act on notices.
- **Overdue & Enforcement**: notices past the referral window, and notices coming due for a reminder.
- **Offences & Penalties**: the catalogue of offences a notice can be issued under.
- **Infringement Settings**: the council's time to pay, reminder and referral periods (administrators only).

The dashboard shows tiles for **On issue**, **Overdue**, **Outstanding** and **Received**, a chart of **Notices by what they were issued for**, a **Waiting on the council** list (**Reviews to decide**, **Drafts not yet issued**, **Overdue, ready to refer**, **Elected to court**), the **Withdrawal rate**, and **Offences ready to issue under**, which shows how many offences have a penalty set.

## Everyday tasks

### Find a notice

1. Open **Penalty Notices**.
2. Filter by status (**All statuses**, or one status such as **Served** or **Under review**).
3. Filter by what it was issued for (**Everything**, **Parking**, **Companion animals**, **Waste & litter**, **Environment**, **Food & health**, **Local approvals** or **Other**).
4. Type a **Registration number** to find every notice against one vehicle.
5. Click a row to open the notice.

### Write a new notice

1. Open **Penalty Notices** and click **New notice**.
2. Choose the **Offence**. Offences are grouped by category and show their code. Once chosen, the Act, clause and any guidance for the officer appear beneath.
3. Check **Date and time of the offence**. It starts at the current time.
4. Enter **Where** the offence happened.
5. Read the penalty panel. It shows the amount for the financial year the offence falls in, which may not be this year's figure.
6. Under **The vehicle, if there is one**, enter the **Registration**, **State**, **Make** and **Model**.
7. Under **Who it is against**, enter the **Name** and **Address**. Tick **It is against a corporation** if it is, which may carry a higher penalty.
8. Enter **What the officer saw**.
9. Click **Record as a draft**.

The notice gets a notice number and the status **Draft**.

### Issue and serve a notice

1. Open the draft notice and click **Issue**.
2. If it was left on the vehicle or handed over at the time, tick **It was served at the same time** and choose **How it was served** and **When**.
3. Click **Save**.

If you did not serve it at the same time (for example, it will be posted tomorrow), come back later:

1. Open the notice, which now shows **Issued**, and click **Record service**.
2. Choose **How it was served** (**Left on the vehicle**, **Handed to the person**, **Posted** or **Emailed**) and **When**.
3. Click **Save**. The notice shows the date it is **Payable by**.

### Record a review request

1. Open a served notice and click **Review requested**.
2. Choose the **Ground** (for example **Mistake of identity**, **The offence was not committed** or **Exceptional circumstances**).
3. Enter **Who asked** and **What they said**.
4. Click **Save**.

While a review is open the notice is not referred and no reminder goes out.

### Decide a review

You need the deciding permission for this.

1. Open the notice. Under **Reviews**, click **Decide it**.
2. Choose the **Decision**: **Confirm the notice**, **Withdraw it**, **Give a caution instead** or **Extend the time to pay**.
3. Write the **Reasons**. They are sent to the person who asked.
4. Click **Save**.

Extending the time to pay restarts the clock from today.

### Nominate a driver

1. Open a notice with a vehicle and click **Nominate driver**.
2. Enter **Who was driving**, **Their address** and **Licence number**, and tick **A statutory declaration was sighted** if it was.
3. Click **Save**.
4. Someone with the deciding permission then opens the notice and, under **Driver nominations**, clicks **Decide it**. They choose **Accept it** or **Reject it** and add a note (a reason is required to reject).

Accepting withdraws this notice and issues a fresh one to the driver, with the same offence and date, so the same penalty applies.

### Withdraw a notice or give a caution

You need the deciding permission for this.

1. Open the notice and click **Withdraw** or **Caution instead**. You can also choose **Withdraw** from the register row's action menu.
2. Enter **Why**.
3. Click **Save**.

The notice stays in the register as **Withdrawn** or **Caution given**, and its charge is cancelled.

### Record a court election

1. Open a served notice and click **Court elected**.
2. Enter **What was received** and click **Save**.

A notice elected to court is never referred for enforcement.

### Refer an overdue notice for enforcement

1. Open **Overdue & Enforcement**. The **Overdue, past the referral window** list shows notices you may refer.
2. Click a notice to open it, then click **Refer**.
3. Enter **The agency's reference, if you have it yet**.
4. Click **Record the referral**.

iConciergeCRM does not send anything to the enforcement agency. This records that you referred it, so the council's file shows where it went. You do the sending in the agency's own system.

### Mark reminders as sent

1. Open **Overdue & Enforcement** and look at **Coming due, a reminder before the due date**.
2. Tick the notices a reminder has gone out for.
3. Click the **Mark as reminded** button (it shows how many you ticked, for example **Mark 3 as reminded**). The date is recorded so the same person is not reminded again.

## Rules the system enforces

- A notice moves through **Draft**, **Issued**, **Served**, and then may become **Under review**, **Court elected**, **Referred**, **Paid**, **Withdrawn** or **Caution given**.
- The penalty is the amount set for the financial year in which the offence happened, not the current year. If that year does not exist in Fees and Charges, or has no amount for the offence, the notice cannot be issued.
- An offence with no penalty fee linked cannot have a notice issued under it.
- A vehicle offence needs either a registration number or a person it is against.
- A notice can be left on a vehicle without anyone named. Any other way of serving it must name a person or company.
- The time to pay runs from the day the notice is served, not the day it was written. The default is 28 days.
- Only a draft notice's details can be edited. Once issued, a notice with wrong details must be withdrawn and a fresh one issued.
- A notice can only be served once.
- A paid notice cannot be withdrawn or cautioned until the money has been refunded.
- A caution is only available if the council's settings allow cautions.
- Only one review can be open at a time on a notice.
- A review decision needs reasons. Rejecting a nomination needs a reason.
- A notice is only offered for referral once it has been served, is unpaid, and is past the council's referral window after its due date. Notices under review or elected to court are never referred.
- A penalty is paid in full. Residents can pay their own notice in the resident app.
- Writing and serving a notice, recording a review request and nominating a driver need edit access. Withdrawing, cautioning, recording a court election, referring, deciding reviews and deciding nominations need the separate deciding permission.
- Demerit points are shown for information only. iConciergeCRM applies none of them.

## For administrators

- **Offences & Penalties**: the catalogue ships with offences across parking, companion animals, waste, environment, food and health and local approvals, but with no amounts. Click **New offence** or open an existing one to set the **Code**, **Offence, as printed on the notice**, **Act it is issued under**, **Clause**, **Group**, **The fee that holds the penalty**, **The fee for a corporation, where one pays more**, **Demerit points**, **Order**, **It is a vehicle offence**, **Officers may issue under it** and **Guidance for the officer**.
- The penalty amounts themselves are set against each fee for each financial year in Fees & Charges. The **Penalty held in** column shows "nothing, cannot issue" for any offence without a fee.
- **Infringement Settings**: **Days to pay** (not less than 28), **Remind this many days before** (leave empty to send none), **Refer this many days after due**, **The enforcement agency this council refers to**, **This council may give a caution instead of a penalty notice**, and **What a resident is told about asking for a review**, which appears beside the notice in the resident app. Click **Save settings**.
- Permissions: viewing the register, editing (writing and serving), deciding, and configuration are separate. An officer at the kerb normally holds view and edit but not decide.

## Frequently asked questions

**Q:** Why is the penalty different from the current schedule?
A: A notice carries the penalty that applied in the financial year of the offence. A notice written in July for a June offence uses the June figure.

**Q:** Why can I not issue a notice for this offence?
A: The offence has no penalty fee linked, or no amount is set for the year of the offence. An administrator needs to set it in Offences & Penalties and Fees & Charges.

**Q:** When does the 28 days start?
A: From the day you record service, not the day the notice was written or issued.

**Q:** I made a mistake on a notice that has been issued. Can I edit it?
A: No. Only drafts can be edited. Withdraw it with a reason and write a fresh one.

**Q:** Why do I not see the Withdraw button?
A: Withdrawing needs the deciding permission, which officers who write notices do not usually hold.

**Q:** The person has paid but wants it withdrawn. What do I do?
A: Refund the payment first, then withdraw the notice.

**Q:** Does Refer send the notice to the enforcement agency?
A: No. iConciergeCRM records the referral and the agency's reference only. The sending is done in the agency's own system.

**Q:** Why is this overdue notice not on the enforcement list?
A: It may be under review, elected to court, not yet past the council's referral window, or paid in full.

**Q:** What happens when a driver nomination is accepted?
A: The original notice is withdrawn and a new one is issued to the nominated driver for the same offence and date.

**Q:** Can the council issue a caution instead?
A: Yes, if **This council may give a caution instead of a penalty notice** is ticked in Infringement Settings. A caution cannot be given on a notice that has been paid.

## Related

- [Parking Permits](parking.md)
- [Companion Animals](animals.md)
- [Food and Health Inspections](health.md)
- [Orders and Notices](orders.md)
- [Permits and Approvals](permits.md)
