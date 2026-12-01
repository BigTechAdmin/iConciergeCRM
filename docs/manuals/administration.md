# Administration: user manual

Administration is where the council looks after iConciergeCRM itself: who can sign in and what each person may do, how staff prove who they are, single sign-on with Microsoft Entra ID, which modules the council runs, whether the system is healthy, which other council systems may use the API, and the separate test and training copies of iConciergeCRM. System administrators, the council's IT contact and the ICT security officer use it. Officers use one small part of it themselves: their own password and second factor.

## Getting there

Open **Administration** in the left menu. The entries you see depend on your permissions:

- **Users & Roles**: staff accounts, roles, single sign-on and multi-factor authentication.
- **Integration**: integration clients, the API contract and the reporting views.
- **System Health and Maintenance** (a folder): **System Health** (checks, availability, maintenance, incidents, restore tests and the exit export), **Backups** and **Restore**.
- **Council Identity**: the council's name, contact and payment details, the location a new property starts with, the brand and the appearance.
- **Modules**: what the council runs, in the staff app and the resident app.
- Other entries such as **Audit Trail**, **Disposal & Holds**, **Encryption & Storage** and the templates screen, which have their own manuals.

Your own security settings are in the account menu at the top of the screen (the button that says **Hi** and your name): **Change password**, **My security** and **Sign out**.

The test and training environments are set up and refreshed on the server with the launchers described in [Test and training environments](#test-and-training-environments).

## Everyday tasks

### Sign in

1. Open the staff app. Enter your **Username or email address** and your **Password**.
2. Click **Sign in**. If single sign-on is set up, you can click **Sign in with** and your provider's name instead.
3. If you use an authenticator app, the **Two-step sign-in** screen asks for the 6-digit code from the app. If you do not have your phone, click **I don't have my phone** and enter one of your recovery codes.
4. If an administrator has reset your password, you are asked to **Change your password** before you continue.

After five wrong passwords the account is locked for 15 minutes. An administrator can reset it sooner.

### Change your own password

1. Open the account menu and click **Change password**.
2. Enter your **Current password**, your **New password** and **Confirm new password**.
3. Click **Change password**.

### Set up multi-factor authentication for yourself

1. Open the account menu and click **My security**.
2. Click **Set up an authenticator app**.
3. Open your authenticator app (Microsoft Authenticator, Google Authenticator, 1Password and so on) and scan the code. If you cannot scan it, click **Show the setup key** and type the key in.
4. Enter the code your app is showing. Nothing is switched on until this works.
5. Save the recovery codes. Each one signs you in once if you lose your phone, and they are not shown again. Use **Copy codes** or **Print**, then click **I have saved them, continue**.

On **My security** you can later click **New recovery codes** (the old ones stop working) or **Turn off** (only if multi-factor authentication is not required of you).

If your role or the council requires a second factor, you are asked to set one up when you sign in, possibly after a grace period.

### Add a staff member

1. Open **Administration**, **Users & Roles**, tab **Users**.
2. Click **Add user**.
3. Enter the **Username** (required), **Display name**, **Email**, choose a **Role**, and set an **Initial password** (required).
4. Click **Save**.

Give the person their username and initial password. They are asked to choose their own password as they sign in.

### Reset a password or deactivate an account

1. On the **Users** tab, open the row menu for the person.
2. Choose **Reset password**, enter a **New temporary password** and click **Reset password**. The person is asked to change it at their next sign-in.
3. Or choose **Deactivate** to stop the account signing in, and **Reactivate** to restore it.
4. **Delete** removes the account altogether, after a confirmation.

### Help someone who has lost their phone

1. On the **Users** tab, choose **Security…** from the person's row menu.
2. Under **Multi-factor authentication**, click **Reset (lost phone)** and confirm.

The person can sign in with just their password until they set up a new device. Only do this when you are certain who you are talking to. The reset is recorded against your name in the sign-in log.

### Lend someone a role for a while

1. On the **Users** tab, choose **Edit** for the person.
2. Under **Temporary access**, click **Lend a role…**.
3. Choose the **Role**, the **First day** and **Last day**, and enter **Why** (for example acting Rates Team Leader while a colleague is on leave).
4. Click **Lend the role**.

The access applies from the first day and ends by itself after the last. Click **End early** to stop it sooner. The **Temporary Access** tab lists everyone who has, or will have, temporary access.

### Create or change a role

1. Open the **Roles & permissions** tab and click **Add role**, or choose **Edit** on an existing role.
2. Enter the **Name** and **Description**.
3. Under **Module access**, choose a level for each module: **No access**, **Read only**, **Read & add / edit**, **Read, add / edit & delete** or **Administrator**. Tick any special actions listed under a module.
4. Under **Administration**, tick **User & role administration**, **System configuration** or **System health & alerts (read only)** as needed.
5. Optionally limit **Accounts this role may journal to** with **Account code starts with**.
6. Under **Sign-in security**, tick **Require multi-factor authentication of everyone with this role** where the role holds sensitive powers.
7. Click **Save**.

System roles can be viewed but not edited. The Full System Administrator role has complete access and cannot be edited.

### See who is signed in and who signed in

1. **Users Online** lists staff with an active session seen in the last 15 minutes. It refreshes itself.
2. **Login & Logout Events** lists each **Sign in**, **Sign out** and **Failed sign in**. Search by login name.

### Run an access review

1. Open the **Access Reviews** tab.
2. Click **Raise a review round now** to ask managers to review their staff's access.
3. Under **For you to act on**, click **Record what was done** for each item, describe the change (or that it was checked and correct) and click **Record it**.
4. The **Access review report** lists every active sign-in with anything worth asking about it, such as full access, no staff profile, no recent sign-in or temporary access.

### Fill in the council's identity

1. Open **Administration > Council Identity**. The **Identity** tab is open.
2. Choose **Guided steps** to go through it one step at a time, or **List** to see every field on one page. The choice is remembered on this computer.
3. In **Guided steps**, fill in **The council**, **Contact details**, **How ratepayers pay** and **Location defaults**, pressing **Next** after each. **Next** stops if the council name is empty. Click a step's name in the stepper to go back to it.
4. **Check and save** shows every answer. Press **Save council identity**.
5. **Location defaults** are what a new property starts with: country, Local Government Area, county, parish, locality, riding and the default ward. A new property's State is the **Jurisdiction** given under **The council**, so it is not asked twice. These were on the separate Council Details screen, which is now part of this one.

### Load a state configuration pack

1. Open **Administration > Council Identity**.
2. Under **State configuration packs**, press **Load the Victoria pack**.
3. The council's state becomes Victoria on Melbourne time, and Victorian public holidays, title types (lot on LP, PS, TP and CP, and crown allotments), planning zones and the four-bin kerbside service with Victorian lid colours are loaded. A starter set of request types with service levels and help articles is added.
4. Nothing already set up is removed. A title type or zone still used on a property stays. Loading it again changes nothing.

### Switch a module on or off

1. Open **Administration**, **Modules**.
2. Under **The staff app**, press a module's switch to turn it on or off. Under **The resident app**, switch resident features on or off and choose where each one shows (**On the home screen** or **In the menu**).
3. If switching a module off would also switch off others that depend on it, the screen names them and asks you to confirm.
4. Click **Save modules**. Until you save, nothing changes for anybody; **Discard changes** throws your changes away.

Switching a module off removes it from the menu and stops its screens answering, for everyone. Nothing is deleted, and switching it back on returns everything as it was.

### Check that iConciergeCRM is healthy

1. Open **Administration**, **System Health**.
2. Read the summary line at the top ("Everything is working", or what needs attention). Click **Run checks now** if you do not want to wait for the next automatic check.
3. Read the tiles: **Last backup**, **Jobs waiting**, **Dead letters** (jobs that failed for good, often an unsent email) and **Build**.
4. Read **Checks**, **Background job queue**, **Recent alerts** and **Log file** for detail.
5. Tick **Refresh every 30 seconds** to keep the screen current, or click **Refresh now**.

If a red banner says alerts are not reaching anybody, the alert email address is missing or the last alert email failed, so nobody is being told about problems.

### Record a restore test

1. Run **Restore-Test.bat** on the database server. It restores the newest backup into a scratch database, compares it with the live one, removes the scratch copy and records the result under **Restore tests** on System Health.
2. For a restore done by hand (such as the yearly disaster recovery exercise on another machine), click **Record a restore test done by hand**.
3. Enter the **Date of the test**, the **Outcome** (Passed, Partly worked or Failed), the **Backup file**, **Age of the backup (hours)**, **Time to restore (minutes)**, **Restored to (machine)** and **What was done and checked**.
4. Click **Save**.

The banner at the top of **Restore tests** says when the last passing test was and whether one is due. A restore test is expected at least every quarter.

### Record planned maintenance

1. On **System Health**, under **Planned maintenance**, click **Record planned maintenance**.
2. Enter when it **Starts** and **Ends**, when the **Council told**, and **What it is for**.
3. Click **Save**.

Maintenance the council was told about at least seven days ahead is excluded from the availability figure. With less notice it counts as downtime.

### Record and close an incident

1. Under **Incidents**, click **Record an incident**.
2. Choose the **Priority** (P1 to P4), and enter when it was **Reported**, **Reported by**, the **Owner** and **What is wrong**. Click **Record**.
3. As it progresses, click **Update** on the incident. Use **Responded now** and **Restored now** to stamp the times, and fill in **Impact**, **Root cause**, **What restored service** and **What will stop it happening again**.
4. Click **Save**, or **Save and close** when it is finished.
5. Click **Root cause report** to download the report.

### Make an exit export

1. On **System Health**, under **Exit export**, click **Make an exit export now**.
2. Wait for the list to show it as **Finished**. It updates by itself while the export runs.
3. Note the **Folder** on the server where it was written.

The folder holds a file for every table, every attachment as the file it was, the column definitions and a checksum for each file. Passwords, second factor seeds and other credentials are left out. Bank details are included, so keep the folder as securely as the database.

### Add an integration client

1. Open **Administration**, **Integration**, tab **Integration clients**.
2. Click **Add an integration client**.
3. Enter **Which system is it?**, choose the role it acts with under **It acts with the role**, enter **What it is for**, and set **Requests a minute** and **Token lasts (minutes)**.
4. Click **Add and show the secret**.
5. Copy the client id and client secret into the other system, then click **I have copied it**. The secret is not shown again.

Use **New secret** to replace a secret (the old one stops working at once) and **Revoke** to switch a client off permanently.

## Single sign-on and roles from Entra groups

These settings are on **Administration**, **Users & Roles**, tab **Single Sign-On & MFA**.

### Turn on single sign-on

1. Register iConciergeCRM with your identity provider. In Entra ID this is an app registration with the platform set to single-page application.
2. Under **Identity provider**, tick **Enable single sign-on**.
3. Enter the **Button label** staff will see, the **Issuer URL**, the **Application (client) ID** and the **Redirect URI** (click **Use this address** to fill in this staff app's address). A **Client secret** is optional. Fill in **Discovery URL** and **Scopes** only if your provider needs them.
4. Under **Matching staff to iConciergeCRM accounts**, choose whether to link existing accounts by verified email on first sign-in, whether to create accounts automatically (and with which **Role for new accounts**), and which **Permitted email domains** are accepted.
5. Tick **On sign-out, also sign out of the identity provider** for shared counter computers.
6. Click **Test connection**, then **Save settings**.

### Set roles from Entra groups

1. In Entra, add a groups claim to the iConciergeCRM app registration (Token configuration, Add groups claim, Groups assigned to the application).
2. In iConciergeCRM, under **Roles from Entra groups**, add a row for each group: the **Group name**, the **Object id, app role or SCIM name**, the iConciergeCRM **Role** and a **Priority**. Click **Map group**.
3. Tick **Roles follow Entra groups**.
4. Choose what happens to **Someone in none of the mapped groups**: **Cannot sign in (recommended)** or **Signs in with the role they already hold**.
5. Click **Save settings**.

From then on every single sign-on sets the person's role from their groups. Where a person is in several mapped groups, the lowest priority number wins. Break-glass administrators are never changed.

### Switch leavers off automatically (SCIM)

1. Under **Automatic provisioning (SCIM)**, tick **Accept provisioning from Entra** and save.
2. Click **Make a token**. Paste it into Entra as the secret token. It is shown once, and making a new one stops the old one working.
3. In Entra, open Enterprise applications, iConciergeCRM, Provisioning, set it to Automatic, and enter the tenant URL shown on the screen.

Entra then creates accounts for people assigned to the application, keeps names current, and switches off the account of anyone removed, ending every session they hold. Nothing is deleted. The server must be reachable from Microsoft's provisioning service.

### Sign in through a SAML identity provider

For an identity provider that speaks SAML 2.0 (ADFS, Okta, Ping, Shibboleth, or an Entra ID SAML application). Staff are matched to their accounts, and roles follow groups, by the same rules as above.

1. Under **SAML 2.0 single sign-on**, give your identity provider the metadata address shown, or enter this service's entity id and assertion consumer address there by hand.
2. Enter the **Identity provider entity id**, the **Identity provider sign-in address** and the provider's **signing certificate**. While the provider changes its certificate, paste the new one into **Second certificate**.
3. Enter **This service's entity id**, the **Assertion consumer address** and the **Staff app address**.
4. If the provider names its attributes differently, change **Email attribute**, **Name attribute** and **Groups attribute**.
5. Tick **Offer SAML sign-in on the sign-in page** and press **Save SAML settings**.

The identity provider must sign the assertion or the response with SHA-256. A response is refused if it has been changed, is meant for another service or address, has expired, does not answer a sign-in started here, or has been used before.

### Set the authentication policy

1. Under **Authentication policy**, choose **iConciergeCRM passwords**: **Allow iConciergeCRM passwords (recommended)** or **Single sign-on only for linked accounts**.
2. Under **Multi-factor authentication**, tick **Require a second factor of everyone** if wanted, and set **Days to enrol before it becomes compulsory** (0 means at the next sign-in).
3. Tick **Don't ask again when the identity provider has already done multi-factor authentication** if Entra already does it.
4. Click **Save policy**.

## Test and training environments

A council can run up to three copies of iConciergeCRM side by side on its own machines: production, test and training. Test is for rehearsing upgrades, rates runs and notification campaigns. Training is for a training room, or for testing while test is busy with a rehearsal. Each has its own database, its own settings and its own ports, and all three can be open at once.

### What protects test and training

- **Nothing leaves.** No email, text message, push alert or payment gateway call reaches anybody. It is blocked by the server, not by a setting on a screen. Everything that would have been sent is counted on **System Health** under **Outbound sending**.
- **The band.** A band across the top of every staff and resident screen names the environment and cannot be closed. It says when the copy was taken and at which point in the year.
- **The stamp.** Each database records what it is. The server only sends anything when both its settings and its database say production.

### Setting them up

1. Set up production first with **Setup.bat**.
2. Double-click **Setup-Test.bat** to build the test environment beside it, or **Setup-Training.bat** for the training environment.
3. Start them with **Start-Test.bat** or **Start-Training.bat**. The resident app for each is started with **Start-Resident-App-Test.bat** or **Start-Resident-App-Training.bat**.

### Promote configuration from test to production

**Administration > Configuration Promotion** carries the council's configuration from one environment to another, so a change made and tested in test reaches production exactly as it was tested. It needs **admin.config**.

1. In the environment where the change was made, open **Export a package**, choose the parts to carry (request types and categories, form fields, workflows, service level policies, calendars, escalation rules, location routing, notification and letter templates, survey settings, knowledge categories, roles and the reason lists), and press **Download the package**. It is a file you keep; it holds codes, never internal ids, and no passwords, keys or tokens.
2. In the other environment, open **Import a package** and choose the file. The screen shows, part by part, what would be added and changed and what is already the same. Anything not in the package is left alone. A package that refers to something this environment does not have (a status, an organisation unit, a zone layer) is reported and cannot be applied until it is fixed.
3. Press **Apply the package**. Everything is applied at once, or nothing is.
4. **Imports and reversals** lists every import with who exported it, from which environment, and who imported it. **Reverse** puts every changed item back as it was and removes what was added (or switches it off when something now uses it). A changed workflow arrives as a new version, and reversing publishes the earlier version again. Reverse the most recent import first.

### Refreshing from production

**Refresh-Test.bat** and **Refresh-Training.bat** copy production into the test or training database. Close the test or training server windows first, or the restore will fail. Each refresh:

1. checks that the source is production and the target is not, and refuses otherwise;
2. takes the same backup **Backup.bat** takes;
3. restores it into the target and stamps the copy as test or training;
4. keeps or scrambles contact details, as you choose;
5. records when, from which backup, what was done with contact details, and the point in the year.

It only ever runs one way, from production to test or training. Nothing in it can overwrite the live system.

**Contact details.** Run without options and the launcher asks: K to keep, S to scramble. Or say which:

- **-Contacts Keep** keeps the real contact register. Nothing can reach it because sending is blocked. Choose this when the copy sits on the same secured network as production and is used by the same staff.
- **-Contacts Scramble** replaces every email address and mobile number with invented ones, gives people invented names and postal addresses, and removes tax file numbers, staff bank details and licence numbers. Choose this whenever anyone not entitled to see the contact register can reach the copy, such as a training cohort or an external tester. It is the usual choice for training, and it cannot be undone on that copy.

**The point in the year.** Say which moment the copy is of with **-Point**:

| -Point | When to use it | What it lets the council rehearse |
| --- | --- | --- |
| **YearEnd** | After the financial year is closed | The financial statements, the audit file, the first month of the new year |
| **RateStrike** | After the levy is struck | Notices, instalments, BPAY files, the first reminder run |
| **Revaluation** | After a valuation file is loaded | Categorisation, the rate model, objections |
| **AsNeeded** | Any other time (the default) | Anything |

For example, from a command prompt in the iConciergeCRM folder:

```
Refresh-Test.bat -Point RateStrike -Contacts Keep
Refresh-Training.bat -Point YearEnd -Contacts Scramble
```

The band on the copy then reads, for example, "Copied from production on 1 July 2027, at year end."

**On a schedule.** Both refresh launchers run unattended when **-Contacts** is given. To refresh test every week, add a Windows scheduled task that runs **Refresh-Test.bat -Contacts Keep** with the environment variable LGERP_NONINTERACTIVE set to 1, so the window does not wait for a key press. Run the year end, rate strike and revaluation refreshes by hand, because those dates move from year to year.

## ArcGIS layers

1. Choose **Administration > GIS Integration** and go to **ArcGIS layers**.
2. Press **Add a layer**. Give it a key and a name, and paste the layer's address (ending in `/FeatureServer/0` or similar).
3. Choose whether it is a property or an asset layer, and which iConciergeCRM number it is joined on, and name the layer attribute that holds that number.
4. Paste a token if the layer needs one. It is sealed and never shown again; leave it blank to keep the one held.
5. Tick **iConciergeCRM takes its locations from this layer** to allow a pull, and choose the fields a push writes into the layer. Nothing about a person can be chosen.
6. Use **Check pull** or **Check push** to see what would change before running it for real.

## Microsoft 365 calendars and SharePoint

These use the Microsoft Graph app registration already entered for email, which needs the **Calendars.ReadWrite** and **Sites.ReadWrite.All** application permissions in Entra ID.

1. Choose **Administration > GIS Integration** and go to **Microsoft 365 calendars and SharePoint**.
2. Tick **Add appointments to each host's Outlook calendar**, then give each host their calendar under **Concierge > Manage Hosts**.
3. To copy documents to SharePoint, tick the second box, paste the library's drive id, choose the top folder, and list the registers to copy (for example `property, da_application, contract`). Each document is filed under the top folder, the register and the record.
4. Press **Save Microsoft 365 settings**, then **Test the connection**.

Documents about a person (customers, employees, hardship applications, candidates) cannot be chosen, so an erasure or access request in iConciergeCRM reaches every copy. Removing a document in iConciergeCRM removes its SharePoint copy. A failed copy never stops the upload or the booking: it is listed on the same panel, and **File the failed documents again** retries them. SharePoint copies are kept under the library's own retention settings, not iConciergeCRM's disposal schedule. Nothing is sent from a test or training copy.

## Outbound webhooks

These are on **Administration**, **Integration**, tab **Outbound webhooks**.

1. Under **Subscribe a system**, enter a name and the other system's https address, tick the events it should hear about (a request created, changing status or finalised, a complaint lodged, a customer updated), and press **Add subscription**.
2. Copy the signing secret shown. It is not shown again; **New secret** makes another and stops the old one working.
3. Press **Send a test** to check the other system answers.

Each event is posted as JSON with the headers X-iConcierge-Event, X-iConcierge-Delivery, X-iConcierge-Timestamp and X-iConcierge-Signature (sha256= and the HMAC SHA-256 of the timestamp, a full stop and the body, using the secret). The other system should answer with a 2xx status within ten seconds. Anything else is tried again after 10 seconds, 30 seconds, 2 minutes, 10 minutes, 30 minutes, 2 hours, 6 hours and 12 hours, then given up. The **Delivery log** shows every attempt and its answer, and **Try again** sends one now. Events carry record ids and references, never a resident's name or contact details.

## Security settings

**Administration > Security Settings** needs **admin.config**. It has three tabs.

### Classification

Enter a **Label**, for example OFFICIAL: Sensitive, and choose its **Colour**. Once saved:

- a band with the label runs across the top of every staff screen and dashboard. It cannot be closed and it is in every screenshot;
- the label is printed in the header and footer of every PDF, Word and Excel export, every printed report and every scheduled report.

To show a different label on some modules (for example PROTECTED on People and Payroll), press **Add a module label**, choose the module and enter its label and colour. Modules not listed show the council label, and exports always carry the council label. **Clear the classification** removes the band and the marking.

### Malware scanning

Every file uploaded by staff, residents, email in and integrations can be checked by a ClamAV scanner running beside the server before it is kept or shown. Enter the **Scanner host** and **Port** (3310 is ClamAV's usual port), press **Check the scanner** to confirm it answers and recognises the standard test file, tick **Scan every upload** and press **Save**.

- A harmful file is refused, and the person uploading it is told in plain words. It is listed under **Refused and held uploads** with who sent it and where, and administrators are told on their notifications.
- While scanning is on and the scanner cannot be reached, uploads are held (not accepted unchecked) and the person is asked to try again shortly. System Health shows the problem, and uploads go through again as soon as the scanner answers.

### Export approval

Enter the number of **Rows allowed without approval**. An export above it, from any list's Export menu, is not downloaded: it waits under **Reporting > Export Requests** for someone with the **Approve exports** permission (Users and Roles, Low-Code Platform). Tick **An export of a whole register, with nothing filtered, always needs approval** to treat a full-register export the same way however small it is. Leave the number blank for no approval.

- Nobody approves their own request. Someone who holds the permission exports straight through, and that is logged as theirs.
- The person who asked is told of the decision, and downloads an approved export from **Export Requests** for seven days. A refusal says why.
- A scheduled report over the limit waits until someone with the permission presses **Approve** on it under Reports, Scheduled reports. It then runs on its own until it is changed; changing a schedule withdraws its approval.
- Every request, approval, refusal and download is in the access log of the Audit Trail and is forwarded to the SIEM.

## Set Up Your Council: what each file holds and how records link

Every template under **Administration**, **Set Up Your Council** now carries every column of the table it loads that can be filled in, not only the common ones. The extra columns are named `x_` and the column name (for example `x_notes`), and are checked and written like the rest. Columns the system fills itself (identifiers, links to other records and calculated columns) are left out. The service request types template also carries the fields of the **Create Request Type** form: workflow, vendor, the division, section and team, fee structure, whether the SLA can be changed, expiry and available-from dates, icon, and the guidance and customer text.

Each step of the wizard has **How this file links to other records**, which names the columns that join it to records loaded earlier. The common joins are:

- **Owners to parcels and properties.** Load customers first, then properties and land parcels, then owners. An owner row names the **Customer Number** of the owner and the **Property Number** (and, where a property has several parcels, the **Parcel** identifier, such as Lot 1 DP 12345).
- **Service requests to customers and properties.** A request row names the **Customer Number** of the person who reported it and, where it is about a place, the **Property Number** or address.
- **Request types to the operational structure.** A request type names its division, section and team by their codes, so load the operational structure (or the request structure) before the request types.
- **Anything with a fee.** Fee structures and fee items are loaded before the records that use them, and are named by code.

Load in the order the wizard lists: a row that names a record not yet loaded is reported as a problem rather than guessed.

### The whole migration package

Under **Before you start**, **Download the whole migration package (zip)** makes one zip file with a CSV file for every step the council runs, numbered in the order to load them, and a **READ ME** that lists them with what each loads after. Each file has the column headings the step recognises and any records already loaded for it (a step with nothing loaded has only the headings). Give it to a council moving its whole system from a legacy one: they fill in each file and load them in number order on the step of the same name, in a test copy first. The package is made fresh each time from the steps themselves, so a new step or a new column is in it from the build that adds it. A step whose records could not be exported still has its file, with the headings only, and is named in the READ ME. Making it needs the data migration permission.

## Backups

**Administration**, **Backups** (with the **admin.health** permission) shows the backups taken and has **Back up now**. In production it backs up the production database, and in test or training the test or training database.

- **On a Windows server** started with Start.bat, it runs the same backup as Backup.bat, with that environment's settings file.
- **On the council's Linux server running the containers**, it uses the database connection the API already uses for the council, so no extra setting is needed, and writes the backup to the backups folder. From this release the deploy sets that folder up: deploy-live.bat (and the test and NIRC variants) updates the server's release script, which keeps the API's backups in the server folder /mnt/lgerp-backups/manual so they outlive the container. Deploy this release and the red warning about BACKUP_DIR on **Backups** clears by itself. If the deploy cannot update the release script (it does not wait for a password), it says so and shows the one command to run on the server once.
- The screen says where a backup is written, and warns when it would be lost with the container.
- From build 60 the system finds a folder from the server by itself when BACKUP_DIR was never set: a folder mounted at /backups, a mounted folder whose name says backup, or else a **_lgerp-backups** folder on the server folder that already holds the attachments. The screen says which, and the red warning shows only when none of these exists. To keep backups on a disk of their own, set BACKUP_DIR as the steps on the screen describe.
- **Backups**, **Restore**, **Refresh Test from Live** and **System Health** are together in the **System Health and Maintenance** folder of **Administration**.

## Restore

**Administration**, **Restore** (with the **admin.config** permission) puts the database back to a backup taken earlier.

1. The list shows the backups in this server's backup folder, newest first, with the environment each came from.
2. Choose **Restore…** on the backup. The backup is checked first: it must open and hold the council's tables.
3. Enter why you are restoring, and type the environment's name to confirm (on production, type **RESTORE PRODUCTION**). A backup taken from another environment needs a tick to say you mean it.
4. Press **Restore this backup**. A safety backup of the database as it is now is taken first, so the restore can itself be undone by restoring that one. If the restore stops part way, the safety backup is put straight back, so the database is never left half restored.
5. The system is slow or does not answer while the restore runs (usually a minute or two), so choose a quiet time. Afterwards everyone signs in again.
6. **Restores done** lists each restore with who did it and why.

Attachments kept outside the database and the keyring are not part of a database backup. Put them back from the same night's copy if they are kept separately (Restore.bat on a Windows server offers to). An encrypted backup opens only with Restore.bat on the server that holds the keyring.

## Refresh Test from Live

**Administration**, **System Health and Maintenance**, **Refresh Test from Live** (with the **admin.config** permission) fills the Test system's database with a copy of Live, so changes can be tried against real data. It is used on the **Test** system. Live is only read, never changed.

1. On the Test system, open **Refresh Test from Live**. **Backups of Live** lists the backups Live has taken, newest first: the nightly backup, and any taken with **Back up now** on Live.
2. To use Live as it is right now, first open the same menu item on **Live** and press **Take a backup of Live for Test**. When it has finished, it appears in the Test system's list.
3. On the Test system, choose **Refresh from this backup…**. The backup is checked first: it must open, and it should be on the same version of the database as Test.
4. Choose what happens to residents' contact details. **Keep them** leaves the real contact register in Test; nothing can be sent from Test, so treat access to Test like access to Live. **Scramble them** replaces email addresses, mobile numbers, names, postal addresses and identity numbers with invented ones; choose it when anyone outside the council will use Test. There is no default.
5. Say why, type **REFRESH TEST** and press **Refresh Test from this backup**. A safety backup of Test is taken first, and put straight back if the restore stops part way.
6. When it finishes, the copy is marked as Test, so nothing can be sent from it to a real person. Everyone signs in again with their Live password. **Refreshes done** lists each refresh with the backup used and what happened to contact details.

If Live's backup is on an older version of the database than Test (Test has a newer build), the screen says so. Either deploy the build to Live first and take a new backup, or tick that you will run the Test deploy again with **-All** straight after the refresh (for NIRC, deploy-nirc-test.bat -All), which brings the database up to the build.

Attachments kept outside the database are not part of the copy, and values encrypted with Live's keyring (such as integration passwords) do not open on Test. On the council's server, the Test system reads Live's backups through a read-only folder that the Test deploy sets up (build 66 or later). On a single Windows machine, it offers the backups Live wrote to the shared backups folder. Refresh-Test.bat still works as before and makes the same copy.

## SMS: Clickatell

**Administration**, **Integrations**, **SMS** offers **MessageMedia**, **Clickatell** and **Another HTTPS gateway**. For Clickatell, create a One API integration for SMS in the Clickatell portal, choose **Clickatell**, paste its key in **One API key**, leave the address blank for Clickatell's standard one, and press **Save text settings**. Send a test text with **Send a test text**, then set **Mode** to **Live: send**. A sender that is a phone number registered with Clickatell is sent as the from number.

## Google Maps and OpenStreetMap

The pages tell Google and OpenStreetMap which website is asking (the site address only, never the page or anything typed). A Google key restricted to websites must list the address staff use, for example `https://lgerp.council.nsw.gov.au/*` or `http://localhost:5173/*`. If Google Maps cannot load, the message now says whether this page's security policy blocked it (restart the website so it serves the current build) or the computer could not download it (open the Google Maps address https://maps.googleapis.com in a new tab; if it does not answer, a firewall, proxy or browser extension is blocking Google).

## Bing Mail

**Administration**, **Integrations**, **Bing Mail**. Bing Customer Service (customerservice@bingmail.com.au, 1300 309 800) enables the API on the council's account and issues an API key. Enter the **Bing account code** and the **API key**, tick **Use Bing Mail**, press **Save**, then **Test the connection**. The panel then gives:

1. **EasyPost Address Check**: check an address (three to six lines) is deliverable.
2. **Returned Mail Listing** and 3. **Failover Listing**: **Bring in returned mail** and **Bring in failovers** read Bing's lists and clear them at Bing, so each record is kept here. With **Mark rates notices returned, or posted after a failed email** ticked, a record whose reference is a rates notice number updates that notice. Bing asks for these to be read no more than once or twice a day.
4. **JSON Mailing Queries**: **Letter status** for given references, and **Recent uploads**.
5. **EasyPost Direct Upload**: send a PDF to Bing, held in the Bing customer portal until it is released there.

## EftSure and Credit Sense

**Administration**, **Integrations**, **EftSure** or **Credit Sense**. Each provider gives its customers an API address, a verification path, a result path and an API key; enter them, tick **Use EftSure** (or **Use Credit Sense**), press **Save**, then **Test the connection**. The address must be on the provider's own domain.

- On a supplier (**Accounts Payable**, a supplier's record), **Bank details verification** shows whether the supplier's current bank details are verified, with **Verify with EftSure**, **Verify with Credit Sense**, or a box to record how an officer confirmed them (for example a call back on a number already on file). A change to the BSB, account number or account name makes the details unverified again.
- On a customer's direct debits, **Bank verification** does the same for the direct debit account with Credit Sense.
- The payment run shows **verified** or **not verified** beside each EFT supplier. Tick **Leave suppliers whose current bank details are not verified out of payment runs** to hold them out of the run.

## Languages and flags

**Administration**, **Languages** shows a flag beside each language and a **Flag** list to change it. The language picker at the top of every screen shows the same flags.

French, Japanese, German and Portuguese can be switched on beside the other languages. Each release of iConciergeCRM brings translations with it (the menus, tabs and common buttons in French, Japanese, German and Portuguese to begin with, and more in later releases), so a newly deployed server starts with them: the **Translated** column says how many came with the release.

So that nobody has to press **Translate everything now** on every server:

1. On one server, press **Translate every offered language now** (or **Translate everything now** on one language). This uses the AI provider set up in AI Intake Settings, which must have credit.
2. When it is done, press **Export translations** on each language. A file is saved.
3. On each other server, press **Import translations** on the same language and choose the file. Or send the files to be included in the next release, and every server has them when it is deployed.

A correction typed by a person is never overwritten by an import or by the AI.

## The AI model

**Administration**, **Integrations**, **AI intake**: for Anthropic (Claude), **Model** and **Photo model** are lists of the Claude models the key can use, and default to the fastest and least expensive (Claude Haiku). Earlier settings that named a retired model are moved to it.

## Field service, SFTP and SIEM

These three are under **Administration > Integrations > All Integrations**.

### Field service or works system

Requests can be sent to the council's field service or works system as work orders, with their type, location, description, priority, due date and up to five photos.

1. Choose **Field service or works system** and press **Change the settings**.
2. Choose how work orders travel: straight to the system's interface (REST), through the council's integration platform (REST to the platform's address), or as a file (to a folder on the server or to an SFTP destination).
3. For REST, enter the address and credential. Enter a **Signing secret** of at least 16 characters and give the same secret to the other system: it signs what it sends back with it.
4. Under **Mapping**, give the other system's name for each request type, priority and field name, and say what each status it sends back means here. Only mapped request types are sent automatically.
5. Tick **Send to** and, if you want, **Send requests of the mapped types automatically when they are lodged**, then **Save**.

The other system posts status, notes, completion details and photos to the inbound address shown on the settings, as JSON (workOrder or requestReference, status, note, completionNotes, completedAt, photos with fileName, contentType and dataBase64), with the header X-Signature: sha256= followed by the HMAC SHA-256 of the body with the signing secret. Notes and photos are added to the request as an internal comment, the mapped status is applied as an officer's change of status would be (the workflow still decides which moves are allowed), and the update is in the request's communications. A failed send is tried again after 30 seconds, 2, 10 and 30 minutes, 2 and 6 hours; failures show on System Health.

### SFTP destinations

Scheduled reports and integration files can be pushed to an SFTP server. Press **Add a destination** and enter the server, port, user name, the private key (without a passphrase; it is sealed in the key vault), the server's host key (the server's administrator can give it to you, or run ssh-keyscan), the folder and a file name pattern ({name}, {date}, {time} and {ext}). **Send a test file** confirms it works. Every delivery is listed under **Deliveries** with its result; a failure is tried again, administrators are told, and System Health shows it until it is sorted out. The server running iConciergeCRM needs the OpenSSH sftp client, which Windows 10 and later include.

### SIEM forwarding

Press **Add a destination**, choose **Syslog over TLS, in CEF** (enter the receiver's host and port, usually 6514, and its certificate authority if it is not a public one) or **Microsoft Sentinel** (the Entra tenant id, the app registration's client id and secret, the data collection endpoint, the rule's immutable id and the stream), and tick the events to send: sign-in (including failed sign-ins), access and exports, permission changes, administrator changes and security. Events are sent every fifteen seconds, each once, starting from the moment the destination is switched on. The last send and any problem show here and on System Health; administrators are told when a destination stops answering, and forwarding carries on from where it stopped.

## Rules the system enforces

- After five wrong passwords an account is locked for 15 minutes. Too many wrong authentication codes also lock it for a few minutes.
- A new password must meet the council's rules (the minimum length is shown on the screen, and common passwords attackers try are refused).
- When multi-factor authentication is required of someone, they cannot turn it off themselves.
- Single sign-on only for linked accounts cannot be chosen unless at least one administrator can still sign in without the provider. Keep at least one administrator flagged as break-glass.
- Break-glass administrators and service accounts are never changed by group mapping or switched off by provisioning.
- Temporary access ends by itself after its last day.
- Integration clients cannot be given a full administrator role. A revoked client cannot be restored; add a new one.
- A Priority 1 incident cannot be closed without its root cause report.
- Modules a module depends on must be switched on first. Switching off a module others depend on switches them off too, after you confirm.
- A refresh never targets production, and refuses if the target database is stamped production or has no stamp.
- In test and training, nothing is sent to residents or staff.

## For administrators

- **User & role administration** opens **Users & Roles**, **Integration** and **Encryption & Storage**.
- **System configuration** opens **Modules** and the other configuration screens, and is needed for the exit export.
- **System health & alerts (read only)** opens **System Health**, so an IT contact or duty officer can answer "is it working?" without being able to change the council's configuration.
- The **Security…** drawer for each user lets you require multi-factor authentication of that person, reset their authenticator, unlink them from the identity provider, and tick **Always allow iConciergeCRM password sign-in (break-glass)**.
- When some active accounts still use a password chosen before the current rules, the **Users** tab offers **Ask them to change it**. Nobody is signed out; each person is asked to choose a new password at their next sign-in.
- **Action Groups** are teams that service requests route to, each with a group email address. Use **Create action group**.
- **Integration**, tab **API contract**: click **Download the OpenAPI document** to give the council's IT team a full description of the API. Tab **Reporting views**: read-only views for tools such as Power BI. Click **Rebuild the views now** if any show as not built.
- Keep the backups and the council's keyring copy in different places, and copy the backups off the server every day. Schedule **Backup.bat** nightly and **Restore-Test.bat** quarterly in Task Scheduler.

## Frequently asked questions

**Q:** How do I clear the BACKUP_DIR warning on Backups?
A: Deploy this release with the deploy batch file. It sets up the server's backups folder for the API container and the warning clears. If the deploy says it could not update the release script, run the command it shows on the server once.

**Q:** How do I put the database back to last night?
A: Open **Administration**, **Restore**, choose **Restore…** on last night's backup, give the reason, type the environment's name and press **Restore this backup**. A safety backup is taken first.

**Q:** Do I have to translate every language on every server?
A: No. Translations come with each release, and **Export translations** on one server and **Import translations** on another carries the rest across.

**Q:** A staff member is locked out. What do I do?
A: Wait 15 minutes, or open **Users & Roles**, find them on the **Users** tab and choose **Reset password**. They choose their own password at their next sign-in.

**Q:** Someone has a new phone and cannot get their code.
A: They can use a recovery code with **I don't have my phone**. If they have none, choose **Security…** on their row and click **Reset (lost phone)**, after confirming who they are.

**Q:** How do I give someone extra access while they act in another role?
A: Edit their account and use **Lend a role…** with a first and last day. It ends by itself.

**Q:** We switched a module off. Is the data gone?
A: No. Nothing is deleted. Switch it back on and everything returns as it was.

**Q:** System Health says a restore test is due. What should I do?
A: Run **Restore-Test.bat** on the database server. The result appears under **Restore tests** by itself.

**Q:** Why did nobody get emails from the test environment?
A: That is deliberate. Test and training block all outbound sending, and System Health counts what was withheld.

**Q:** Should I keep or scramble contact details when refreshing training?
A: Scramble is the usual choice for training, because a training room often holds people not yet entitled to see the contact register.

**Q:** Which -Point should I use before rehearsing the rates notices?
A: **RateStrike**, after the levy is struck. It lets you rehearse notices, instalments, BPAY files and the first reminder run.

**Q:** Someone left the council. How do I make sure they cannot sign in?
A: Choose **Deactivate** on their account. If SCIM provisioning from Entra is on, removing them from the application in Entra switches their account off and ends their sessions automatically.

**Q:** Our integration system's secret has leaked. What now?
A: On **Integration clients**, choose **New secret** for that client. The old secret and every token it holds stop working at once. Give the system the new secret.

**Q:** How do I give a council every migration file at once?
A: On **Set Up Your Council**, under **Before you start**, press **Download the whole migration package (zip)**. It holds a numbered CSV file for every step and a READ ME with the load order.

**Q:** What are Comfortable, Compact and High-density views?
A: How much fits on the screen, chosen for yourself from the account menu (the button with your name). Comfortable has the most space, High density fits the most rows. Nothing about the data changes.

**Q:** What is the Overview tab on Home?
A: The first tab of the Home dashboards, for the start of the day: outstanding rates, rates collected this month, open service requests and debtors outstanding, each opening its register; service requests by status; rates collected over six months; quick actions; and your own most recent changes. Each officer sees only the figures their permissions allow, and nothing from a module the council has switched off. Drag another dashboard in front of it to land there instead.

**Q:** Where has Council Details gone?
A: It is the **Location defaults** step of **Council Identity**. Its State box is gone because the council's **Jurisdiction** already says it.

**Q:** Where are Backups and Restore on the menu?
A: In **Administration**, in the **System Health and Maintenance** folder, with **System Health**.

**Q:** Why can an officer see System Health but not change anything?
A: Their role holds **System health & alerts (read only)** without **System configuration**.

## Related

- [Audit Trail](audit.md)
- [Disposal and Holds](disposal.md)
- [Privacy and Erasure](privacy.md)
- [Notifications](notifications.md)
- [Message Templates](messaging.md)
- [Reports, Forms and the Builders](lowcode.md)
- [Process Mapping](process.md)
