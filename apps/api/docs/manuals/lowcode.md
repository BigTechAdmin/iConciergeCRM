# Reports, Forms and the Builders: user manual

iConciergeCRM includes a set of tools that let the council build its own lists, forms and menu entries without a new release of the software. **Query Builder** builds lists of data, which appear under **Reports** once published. **Form Builder** builds forms for staff or for residents, which are filled in under **Forms** (or in the resident app). **Configure Fields** and **Design this screen** add the council's own fields to registers such as Property and Customers. **Navigation** adds menu entries to the office sidebar and the resident app. Most officers use Reports and Forms; business analysts and system administrators use the builders.

## Getting there

Each of these has its own entry in the left menu:

- **Reports**: published lists, and figures with the transactions behind them.
- **Query Builder**: build and publish lists.
- **Forms**: fill in published forms and read submissions.
- **Form Builder**: design forms.
- **Navigation**: add menu entries.

The field designer opens from **Configure Fields** in the menu sections for Property, Customers, Rates, Streets and Suburbs (and from the equivalent entries in Planning, Assets and Permits). On the Customers, Property, Streets, Suburbs, Assets, Planning and Permits screens, administrators also see a **Design this screen** button in the bottom right corner.

## Everyday tasks

### Run a published report

1. Open **Reports**.
2. Click a list and then **Open →**.
3. If the list has search fields, fill them in and click **Search**. Click **Clear** to remove them.
4. Click **← Reports** to go back.

Under **Figures and the transactions behind them**, click a figure to see every row that makes it up for the dates you choose, and download them.

### Exports that need approval

When the council has set a row limit, an export above it from any list's Export menu says it has been sent for approval instead of downloading. Open **Reporting > Export Requests** to see it. You are told when it is decided; an approved export is downloaded from there with **Download** for seven days. Someone with the **Approve exports** permission approves or refuses other people's requests on the same screen.

### Push a scheduled report to SFTP

When you schedule a report, **Also push to SFTP** sends the file to an SFTP destination the council has set up, as well as (or instead of) emailing it. Untick **Email it to the people below as well** to send it to SFTP only.

### Fill in a published form

1. Open **Forms**.
2. Click a form.
3. Fill in the fields and click **Submit**. The form stays open for another entry.
4. If you can see submissions, click the **Submissions** tab to read every entry sent in through the form, newest first. Click **Fill in** to go back.

### Build a list in Query Builder

1. Open **Query Builder** and click **+ New list**.
2. Enter a **List name** and a key (letters, numbers and underscore, for example open_requests). The key cannot be changed after the first save.
3. Choose the **Data source**, for example Service Requests or Customers.
4. Under **Columns**, tick the columns you want.
5. Under **Filters**, click **+ filter**, choose a field, an operator and a value. Tick **Ask the user at runtime (search field)** and give a **Search label** to turn the filter into a search box on the report.
6. Under **Sort**, click **+ sort** and choose a field and asc or desc.
7. Set the **Row limit**.
8. Click **Run preview** to see live data.
9. Click **Save draft**.

### Publish, unpublish or delete a list

1. Open the list in **Query Builder**.
2. Click **Publish**. It saves the draft and publishes it as a new version, which staff then see under **Reports**.
3. To take it off Reports, click **Unpublish** and confirm with **Take it off Reports**. The list stays saved.
4. To remove it altogether, click **Delete** and confirm with **Delete the list**. This cannot be undone.

The list of saved lists shows each as **published vN** or **draft only**.

### Design a form in Form Builder

1. Open **Form Builder** and click **+ New screen**.
2. Enter a **Screen name** and a key. Tick **Show in the resident app** if residents should see it; otherwise it is staff only.
3. On the **Design** tab, under **Add component**, add a **Section** (or **Card**) first, then select it and add fields inside it: **Text**, **Multiline**, **Number**, **Currency**, **Date**, **Email**, **Phone**, **Checkbox**, **Dropdown** or **Radio**. You can also add a **Heading**, **Text** or **Divider**.
4. Select a component and set its **Properties**: **Field key**, **Label**, **Placeholder / hint**, **Options (one per line)** for dropdowns and radios, and the **Required**, **Read-only** and **Visible by default** ticks.
5. Use the arrows to move components and the cross to remove one.
6. On the **Rules** tab, click **+ Add rule**. Set **WHEN** a field meets a condition, **THEN** an effect (show, hide, require, optional, readonly or editable) on a field. Use **+ effect** to add more.
7. On the **Preview** tab, try the form and its rules. Nothing is saved.
8. Click **Validate**, then **Save draft**, then **Publish**.

### Roll back or take a form down

1. Open the form and go to the **History** tab.
2. Click **Roll back to vN** on an earlier version.
3. To take a form off the app, click **Unpublish** and confirm with **Take the form off the app**. The form and its submissions stay saved.
4. To remove it entirely, click **Delete** and confirm. Every version and every submission is deleted.

### Add a field to a register

1. Open the module's **Configure Fields** menu entry.
2. Click **+ Add a field**.
3. Enter the **Field label** (required) and choose the **Type**: Text, Whole number, Decimal, Currency, Yes / No, Date, Date & time, Rich text or Dropdown list.
4. Fill in any of the optional settings: **Hint text**, **Calculated field** with a **Formula**, required, **Show as a column on the list**, **Initial value**, **Empty text**, **Input mask**, **Display format**, **Validation pattern (regex)**, **Min length**, **Max length**, **Minimum value** and **Maximum value**.
5. Click **Add field**.

To change a field, click **Edit**, make the change and click **Save changes**. Custom fields are marked **CUSTOM** and can be deleted with **Delete**.

### Shape a screen in place

1. On a supported screen, click **Design this screen**.
2. Move fields between sections, hide or show them, or add a new field with its label and type.
3. Add a section if you need a new heading on the form.
4. Click **Done**.

Changes save straight away for every user.

### Add a menu entry

1. Open **Navigation** and click **+ Add menu item**.
2. Choose **Who sees it**: staff (the office sidebar), residents (the app), or staff and residents.
3. Enter the **Label**.
4. Choose what it **Opens**: **A form**, **A list** (staff only), **A web link**, or **A part of the resident app** (residents only). Then choose the form, list or part, or enter the URL.
5. Set the **Section** and **Order**. For residents, add a **Line underneath (optional)** and tick **Also a tile on the home screen** if wanted.
6. Leave **Active (shown in the menu)** ticked and click **Save**.

## Rules the system enforces

- A list or form key must start with a letter and use only letters, numbers and underscore.
- A list or form that is not valid cannot be published. Validate shows the issues.
- A list returns at most 1,000 rows, whatever row limit you enter.
- Only published lists appear under Reports, and only published forms under Forms.
- Each field on a form needs a unique key.
- Form rules run live in the preview and are checked again on the server when the form is submitted.
- A required field cannot be one whose value is filled in automatically.
- A custom field can only be deleted while no record holds a value in it.
- A web link must start with http:// or https://. An entry that opens part of the resident app must be shown to residents. For a resident menu entry, only forms marked for residents are offered.
- Staff menu entries that open a form or a list are only shown to people allowed to use published forms, lists and reports.

## For administrators

Access is set in **Administration**, **Users & Roles**, under **Low-Code Platform**. The **Use published forms, lists & reports** tick lets an officer open **Reports** and **Forms** without being able to design anything. Read access opens **Query Builder**, **Form Builder** and **Navigation** read-only and shows form **Submissions**. Add or edit access lets someone build, publish and delete.

**Configure Fields** and **Design this screen** need **System configuration**.

Deleting a form deletes every submission made through it. Unpublish instead if you only want to stop it being used.

## Frequently asked questions

**Q:** I built a list but staff cannot see it under Reports. Why?
A: It is probably saved as a draft only. Open it in Query Builder and click **Publish**.

**Q:** Can staff type their own search into a report?
A: Yes, if the builder ticked **Ask the user at runtime (search field)** on a filter. It then appears as a search box above the report.

**Q:** Why does my list stop at 1,000 rows?
A: That is the most a list returns. Add filters to narrow it.

**Q:** I published a form change by mistake. Can I go back?
A: Yes. Open the form, go to **History** and click **Roll back to vN** on the earlier version.

**Q:** What is the difference between Unpublish and Delete?
A: Unpublish takes the list or form out of use but keeps it and, for forms, its submissions. Delete removes it permanently.

**Q:** Why can I not delete a field I added?
A: Some records already hold a value in it. A custom field can only be deleted while it is empty everywhere.

**Q:** Will residents see a new form straight away?
A: Only if **Show in the resident app** is ticked and the form is published. The app shows it the next time it is opened. Add it to the resident menu with **Navigation** if you want a menu entry.

**Q:** Can I rename a part of the resident app?
A: Yes. In **Navigation**, add a resident entry that opens **A part of the resident app** and give it a new label. That replaces the wording the app ships with.

**Q:** Who can see form submissions?
A: People with read access to the Low-Code Platform. Officers who can only use published forms see the **Fill in** view only.

## Related

- [Audit Trail](audit.md)
- [Process Mapping](process.md)
- [Administration](administration.md)
- [Notifications](notifications.md)
