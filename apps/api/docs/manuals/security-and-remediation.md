# Security, Supplier Credits and a New Council: user manual

Build 56 works through the Development and Remediation Plan. Most of it is invisible to an officer: how the system is reached, how a sign-in is kept, and what a server refuses to do. A few things are new on screen: supplier credit notes, a warning about possible duplicate bills, a compact view, and a way to set up a new, empty council for a demonstration or a go-live. This manual covers what you will notice and what an administrator needs to set.

## Getting there

- **Compact or comfortable view**: your name at the top of the menu, then Compact view (more on screen) or Comfortable view (more space).
- **Supplier credit notes**: Financials, Accounts Payable, Bills, then Credit on the bill's row.
- **Bill lines in no fund**: Financials, Accounts Payable, Creditor Reports, then the report Bill lines in no fund.
- **The security check**: Administration, System Health, the TLS, CORS and secrets check.
- **A new council**: set up by BTC on the server, then Administration, Set Up Your Council to load its data.

## Everyday tasks

- **Stay signed in after a refresh.** Nothing to do. Your sign-in is now kept in a protected browser cookie that no script on the page can read. If the server cannot use the cookie, the system quietly keeps your sign-in the way it did before.
- **Record a supplier credit.** On the bill's row choose Credit, pick each line the supplier has credited and the amount (without GST), and say why. The credit reverses the expense on the same account and fund as the bill line, takes the GST off in proportion and reduces what is owed on the bill.
- **Check a possible duplicate.** When a bill is saved for the same supplier and the same total as another bill within fourteen days, a warning names the other bill. Check it before it is paid. The same supplier invoice number twice is refused outright.
- **Choose a tighter layout.** Compact view makes boxes, table rows and cards smaller. Your choice is kept for you on that computer.

## Rules the system enforces

- A credit cannot be more than a line has left to credit, or more than is still owed on the bill. Money back on a paid bill is recorded as a refund.
- Every credit needs a reason.
- Bill lines that belong to no fund are listed, never moved into a fund automatically. Which fund an old expense belonged to is an accounting decision.
- Money is rounded to the cent the same way everywhere: half a cent rounds away from zero (1.005 becomes 1.01).
- A journal that does not balance is refused.
- Two payment runs started at the same moment pay a bill once.
- A sign-in from one council is never accepted by another council on the same server.
- Deactivating an officer ends their sign-in straight away.
- Re-sending a message to an outside agency needs the same permission as cancelling it.

## For administrators

- **TLS.** If the server is given a certificate it cannot read, it now refuses to start rather than serve sign-in without encryption. Behind the secure front door (the TLS proxy), set TRUST_PROXY. LGERP_REQUIRE_TLS=true makes a server on plain HTTP refuse to start.
- **Which web addresses may use the system.** By default the staff and resident apps on the same site as the server are allowed and other sites are not. To list them exactly, set CORS_ORIGINS to the two app addresses, separated by a comma.
- **The sign-in cookie.** On by default. SESSION_COOKIES=off switches it off, and the apps go back to the previous way of keeping a sign-in.
- **The database password.** System Health goes red if a server connects with a well-known default password. Change it, then set LGERP_STRICT_SECRETS=true so the server will not start with one again.
- **Large requests.** A request from somebody who is not signed in may only be small, except on the resident, applicant and payment routes that accept a photo or a file. Signed-in uploads are unchanged.
- **A new council beside the others.** BTC runs the new-council tool on the server with the council's code and name. It creates a new, empty database with the reference lists and no demonstration data, and refuses if the database already exists. Add the line it prints to the server's council list, restart, sign in and change the starting password, then load the council's data through Set Up Your Council. The guide for a council moving from Practical lists what to export and in what order.
- **The old Google Maps key.** Earlier packages carried a Google Maps key inside one of the database update files. That file is already on every live server and cannot be changed, so the key stays in it. Revoke the key in the Google Cloud console so it no longer works.

## Frequently asked questions

**Q: Why was I not signed out when I refreshed the page?**
Your sign-in is kept in a protected cookie, and the page fetches it again when it loads.

**Q: What happens if the cookie does not work on our server?**
The system notices straight after you sign in and keeps your sign-in the previous way, so nobody is locked out.

**Q: Can I credit part of a bill line?**
Yes. Enter the amount credited on that line, up to what it has left. The GST is reduced in proportion.

**Q: The supplier refunded a bill we had already paid. Do I use Credit?**
No. A credit only reduces what is still owed. Record the money back as a refund.

**Q: Why did I get a possible duplicate warning?**
Another bill from the same supplier for the same total is dated within fourteen days. It is a warning, not a refusal, because a monthly fixed charge can be genuine.

**Q: Why did a total change by one cent after the upgrade?**
Some modules used to round half a cent down in a few cases. Every module now rounds the same way, half away from zero.

**Q: Does compact view change anything for my colleagues?**
No. It is your choice, on your computer.

**Q: Does setting up a new council touch our existing data?**
No. It only ever creates a new, empty database, and it stops if one with that name already exists.

**Q: Where is the full list of what the remediation plan asked for and what was done?**
In the status page that ships with this build, beside the compliance register. Ask BTC for a copy.
