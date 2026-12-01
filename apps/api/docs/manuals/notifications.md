# Notifications: user manual

Notifications is how the council tells residents things through the resident app: a change to bin collection days, a road closure, an event, or a notice about one resident's own record. It also holds the catalogue of categories and topics residents switch on and off in the app, and shows how many residents would hear each one. Communications officers, customer service team leaders and anyone who sends notices to residents use it.

## Getting there

Open **Notifications** in the left menu. It has these screens:

- **Notifications**: every notice the council has sent, and drafts still being written.
- **Categories & Topics**: the switches residents see on their notification settings screen.
- **Subscribers**: how many residents would receive a notice in each category and topic today.
- **Push Credentials**: the settings that let a notice reach a phone's lock screen (see For administrators).

## Everyday tasks

### Write a new notification

1. Open **Notifications**, then **Notifications**.
2. Click **+ New notification**.
3. Choose a **Category** (required) and, if you want to narrow who hears it, a **Topic**. Leave Topic as "Whole category" to use the whole category.
4. Enter a **Title** (required), for example "Christmas bin collection days".
5. Write the **Message**. This is the whole notice on the resident's phone, in plain words with no formatting.
6. Under **Who it goes to**, choose one of:
   - **Subscribers to this category / topic**: only residents who have it switched on.
   - **All residents**: everyone with an app account, except anyone who has switched the whole category off.
   - **One resident**: a notice about somebody's own record. Search for the **Resident** by name, ID, email or mobile.
7. Optionally, enter **Opens screen**: the resident app screen the notice opens when tapped (for example requests or waste).
8. Under **How it's sent**, leave **Send by** as the category is set, or choose **Choose for this notice…** and tick the extra channels you want.
9. Click **Save draft**, or go straight to sending (below).

The copy in the app is always included. Email only reaches residents whose email address the council holds, and an alert on their device only reaches residents who have installed the app and turned alerts on.

### Send a notification

1. Open the draft (or click **Send…** from the row menu).
2. Check the **Audience** figure. It is counted the same way the send is, so it is the number of residents who will receive it.
3. Click **Send…**.
4. Read the confirmation, which names the number of residents, and click **Yes, send to N residents**. Click **Not yet** to go back.

There is no way to recall or edit a notice once it is sent. If you are offline, the notice is saved as a draft, or queued to send when the connection is back, and the screen tells you which.

### Find a notification you sent

1. Open **Notifications**.
2. Type part of the title or wording into **Search title or wording…**.
3. Use the **All**, **Draft** and **Sent** filters to narrow the list.

Notices raised by other modules (for example a service request status change) carry an **AUTOMATIC** label.

### Check who received a notice

1. Find the sent notice and choose **View recipients** from its row menu.
2. Read the totals at the top for each channel.
3. Search by resident name, customer number or the address it was sent to, or use **Every channel** and **Every outcome** to filter.
4. Click **Clear** to remove the filters.

Each delivery shows a status: **Delivered**, **Sending…**, **Not sent (simulated)**, **Withheld by the test environment**, **Failed** or **Nothing to send to**. The **Read** column shows when a resident opened the copy in their app.

### Delete a draft

1. Choose **Delete** from the draft's row menu.
2. Confirm. Click **Keep it** if you change your mind.

### Check the size of an audience before writing

1. Open **Subscribers**.
2. Read the number of residents with an app account, and how many would receive a notice on each category and topic today.

## Rules the system enforces

- A notification needs a category and a title. A notice to one resident needs the resident chosen.
- A sent notification cannot be edited or deleted. It is the record of what residents were told. Send a follow-up instead.
- A cancelled notification cannot be sent.
- A notice reaches a resident only when the category is on and, if it names a topic, that topic is on too.
- "All residents" still leaves out anyone who has switched that category off.
- Switching a category off stops everything in it, including a notice addressed to all residents.
- The in-app copy cannot be turned off on its own. Switch the whole category off instead.
- Text messages are recorded, not sent. This product has no SMS gateway, so residents see the notice in the app but nobody gets a text. Use email as well if it has to be read today.
- In a test or training environment nothing is sent to anybody. Deliveries show as withheld.
- Some modules mark their notices as carrying personal circumstances. If you do not hold the matching permission, the wording of that notice is withheld from you, but everything else about it is shown.

## For administrators

**Categories & Topics.** If you hold **Manage categories & topics**:

1. Click **+ New category**. Enter the **Name** residents see, an optional **Code** (built from the name if left blank, and fixed once created), a **Description**, a **Colour**, an **Icon** and an **Order**.
2. Choose whether **New residents** are subscribed by default or must opt in. Existing residents keep whatever they have chosen.
3. Choose **How residents are told** by default (in the app, plus email or text if wanted).
4. Click **Save**.
5. Use the row menu to **Edit category**, **+ Add a topic**, **Edit topic**, **Delete topic** or **Delete category**.

A category marked **SYSTEM** is used by the software itself and cannot be deleted; switch it off instead. A category or topic that has already had notices sent in it cannot be deleted either.

**Push Credentials.** This screen holds the Apple and Google keys for lock-screen alerts. A key is never shown back once saved; leave the box empty to keep the stored key. Use **Save these settings** or **Remove the stored key**. While neither is working, the resident app simply does not offer lock-screen alerts.

**Permissions** are set under **Resident Notifications** in the role editor: read access, plus **Send notifications to residents** and **Manage categories & topics**.

## Frequently asked questions

**Q:** Why is the Send button greyed out in the confirmation?
A: The number of residents is still being counted, or something on the form behind it is missing. Wait for the number to appear, and check the title and category are filled in.

**Q:** I sent a notice with a mistake in it. Can I fix it?
A: No. A sent notice cannot be edited or recalled. Send a short follow-up notice with the correction.

**Q:** Why did my texts not arrive?
A: This product has no SMS gateway, so text messages are recorded as **Not sent (simulated)**. Residents still get the copy in the app.

**Q:** The audience says nobody would receive it. Why?
A: Nobody is subscribed to that category or topic right now. Choose a different topic, or check **Subscribers**.

**Q:** What does "Nothing to send to" mean on a delivery?
A: The resident has no contact detail for that channel, for example no email address on file or no device signed up for alerts. Nothing failed. Asking the resident for a contact detail is the fix.

**Q:** Will a resident who switched email off still get the notice?
A: Yes, in the app. The app copy is always included, and the resident's own choice about email or texts is respected.

**Q:** Why can I see a notice but not its wording?
A: It was raised by a module that marks its notices as carrying personal circumstances. Reading the wording needs that module's permission as well. An administrator can grant it in **Administration**, **Users & Roles**.

**Q:** Can I delete a category nobody uses any more?
A: Only if it is not a system category and no notices have been sent in it. Otherwise switch it off, which hides it from residents and stops anything in it being sent.

**Q:** Where do I change the wording of the automatic notices, such as a service request update?
A: That is done in Message Templates, not here. See [Message Templates](messaging.md).

## Related

- [Message Templates](messaging.md)
- [Privacy and Erasure](privacy.md)
- [Administration](administration.md)
- [Audit Trail](audit.md)
