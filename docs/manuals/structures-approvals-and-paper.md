# Structures, Approvals, Paper Timesheets and Purchase Orders: user manual

Build 46 adds to modules that already exist. Service requests and approvals follow the organisation structure. Timesheets can cover a fortnight, be verified by payroll, be printed and be scanned back in. Purchase orders print in the council's layout and are emailed to the supplier. Supplier invoices wait in one capture queue. Assessment and property numbers can have a format, and capital job costs move to work in progress.

## Getting there

- **Service Requests**, then **Manage Request Types**: the organisation structure, the visibility switch, the officer email switch, and the **Responsible Officer** on each type.
- **Service Requests** lists, **Kanban Board** and **Dashboard**: the **Requests** filter with **My Requests**, **Requests Created by Me** and **My Team's Requests**.
- **People & Payroll**, **Approvals**, **Approval Paths**: open a kind to choose the structure it follows, allow a nominated approver, and add a verification step.
- **People & Payroll**, **Payroll**, **Timesheets: fortnights, verification, paper and scans**: Timesheet Settings, Print Timesheets and Scanned Timesheets.
- **Procurement**, **Settings**: requisitions through Approvals, straight-through orders, the order layout, terms, email and receipt signatures.
- **Procurement**, **Purchase Orders**: open an order to print it, email it, hold it, sign for a receipt and see what is outstanding.
- **Procurement**, **Order Emails and Receipts**: failed or held order emails, and bills waiting on a receipt.
- **Financials**, **Accounts Payable**, **Invoice Capture Queue**.
- **Rates**, **Number Formats**.
- **Fixed Assets**, **Capital Job Costs to WIP**.
- **Plant and Fleet**: open a plant item for **Charging basis from a date**.

## Everyday tasks

### Service requests on a structure

1. Since build 48, Service Requests always follow the Org Structure in People & Payroll. There is no structure to choose. The manual **The Org Structure in Service Requests and Procurement** has the detail.
2. On a request type, search for the **Responsible Officer** and choose them. The Directorate, Department, Section and Team fill in from where their position sits, and their email becomes the responsible email. The units are read-only and follow the officer's position.
3. Tick **Email the Responsible Officer every new request** to send each new request, with the answers to the type's own questions. With email not set up, each one is logged as off.
4. Tick **Who sees which request follows the Org Structure** when you are ready. An officer then sees the requests allocated to them and the ones they created; a people leader also sees their direct and indirect reports' requests; the manager of a unit sees every request in that unit and the units under it. Administrators of Service Requests see every request.

### Approvals on a structure

1. In **Approval Paths**, open a kind. **Organisation structure it follows** is the operational structure unless you choose another.
2. Tick **The person raising it may nominate the approver** to let a requisitioner choose who approves. Over the nominee's purchase limit the request still goes up the structure to someone whose limit covers it.
3. Choose a position under **Verification after the approvers** for a last check (payroll verifying timesheets, for example), and give the step a name.
4. In **Procurement Settings**, tick **A submitted requisition goes to Approvals**. The approver sees a warning when the requisition is over the cost centre's budget. Tick **raise its purchase order already approved** for the one-step way.

### Fortnightly timesheets and payroll verification

1. In **Timesheet Settings**, choose **The pay group's whole period**. One sheet then covers the fortnight, filled from the standard week for both weeks, with overtime worked out week by week.
2. Tick **Payroll verifies each timesheet** and choose the payroll position. After the manager approves, the sheet shows **Approved, waiting for payroll to verify**. Payroll accepts it in the Approvals inbox, or returns it with what needs correcting.
3. A returned sheet goes back to the employee, and when they submit it again it goes through the manager and payroll on the same approval, with one history.

### Paper and scanned timesheets

1. **Print Timesheets**: tick the people (a whole crew if you like), choose a day in the period, and choose whether to fill in what is already entered. Each page carries a QR code and a sheet code.
2. Change the columns, title, footer and signature boxes in **Timesheet Settings**.
3. **Scanned Timesheets**: upload the scanned PDF or images. Each page is read on the council's own server and matched by its sheet code.
4. Open a page. Check each row against the image beside it; highlighted rows were read with low confidence or did not make sense. Tick **The supervisor signed the sheet** and press **File on the timesheet**.

### Purchase orders, receipts and invoices

1. Add an **Orders email** on the creditor if orders go to a different address.
2. On an order, **Print portrait** or **Print landscape**, **Email to supplier**, or **Hold the email** until it is released. The send log shows every attempt.
3. Under **Sign for a receipt**, choose **Goods received** or **Service delivered** and type the name of the person signing.
4. When matching an invoice, add **Lines not on an order** for freight or other charges, each with its account and cost centre.
5. **Order Emails and Receipts** lists failed and held emails to send again, and bills waiting on a receipt with **Prompt the requisitioner**.

### The invoice capture queue

1. Drop invoices onto the box, several at once, or set up an Email In mailbox with the purpose **Supplier invoices**.
2. Press **Work on it**. Nobody else can work on it at the same time.
3. The drawer shows the invoice details, each line, and the open order lines it matches, best first. Match it in Procurement, then mark it **Done** or **Set aside** with a reason.

### Number formats and capital costs

- **Number Formats**: tick **Issue new numbers in this format**, set the prefix, length and check digit, and save. Numbers already issued are kept.
- **Capital Job Costs to WIP**: costs posted to a capital job with a work in progress asset are listed by kind. Press **Move to WIP**, or tick to move them each day. Capitalise the asset from Work in Progress when it is finished.

## Rules the system enforces

- Only an administrator of Service Requests sees every request once visibility follows the structure; everybody else sees their own, what they created and their reports' requests.
- A requisition waiting in Approvals is decided there, not with the Approve button on the requisition.
- Whoever raised an approval does not approve it, unless the council allows it with a reason; a straight-through order is raised in the requisitioner's name, so the approver approves it as the second person.
- Over a nominee's purchase limit, the request goes up the structure to a position whose limit covers it.
- A timesheet waiting for payroll is not paid. A returned timesheet goes back through the manager and payroll on the same approval.
- Only an approved purchase order can be emailed. A held order is not sent until it is released, and a failed send stays on the worklist.
- Where the council asks for it, a bill against an order is held until somebody has signed for the goods or service.
- One officer works on a captured invoice at a time; setting one aside needs a reason.
- Capital job costs move to work in progress once each; running it again picks up only what is new.
- Assessment and property numbers already issued keep their numbers when a format is switched on.

## For administrators

- **Visibility and the officer email**: Service Requests, Manage Request Types, in a request type's SLA & Routing. The structure itself is the Org Structure in People & Payroll.
- **Approval paths**: Approvals Inbox, Approval paths. The structure a kind follows, nomination and the verification step.
- **Procurement Settings**: requisitions through Approvals, straight-through orders, the order's email, layout and terms, and receipt signatures.
- **Timesheet Settings**: weekly or pay group sheets, payroll verification and its position, and the printed layout.
- **Payables Settings**: the optional cloud reader of invoice lines, off until switched on and recorded in the AI register.
- **Email In**: a mailbox with the purpose Supplier invoices feeds the capture queue.
- **Number Formats**: Rates, Number Formats.
- **Set Up Your Council**: the Payroll, Creditors and Rates workbooks, .xlsx files, the standard week and purchase delegation datasets. Load into a test tenant first.

## Frequently asked questions

**Q: Why can an officer no longer see a request they could see yesterday?**
A: Visibility now follows the structure. They see requests assigned to them, the ones they created, and their reports' requests. An administrator of Service Requests can still see every request.

**Q: Does the Responsible Officer replace the team?**
A: No. The request is still routed to the type's team and assigned as before. The Responsible Officer is told about each new request and fills the units.

**Q: Who approves a requisition over my nominee's limit?**
A: The next position up the structure whose purchase limit covers the amount.

**Q: Is a sheet waiting for payroll paid?**
A: No. With verification on, only sheets payroll has accepted go to the pay run, and pay close lists the ones still waiting.

**Q: Where does a scanned page go?**
A: It stays on the council's server, and once filed it is a document on the timesheet.

**Q: Is the cloud reader on?**
A: No. Invoices and scans are read on the council's own server. A council can switch on its configured AI to read invoice lines in Payables Settings; it is recorded in the AI register.

**Q: Can I load our timesheet patterns and delegation register?**
A: Yes. Set Up Your Council has Standard Timesheet Patterns (one row per person per day) and Purchase Delegation Limits (one row per position). Both accept .xlsx or CSV.

**Q: What happens when I paste an email into Ask iConcierge?**
A: It reads the sender's name, email, phone and address and opens Create Customer with them filled in. Nothing is saved until you press Save.
