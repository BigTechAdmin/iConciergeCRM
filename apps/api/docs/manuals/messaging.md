# Message Templates: user manual

Message Templates is where the council decides what its automatic notices to residents say. Every time the system reaches a moment that tells a resident something (a service request received, a booking confirmed, a status changed), it sends a notice. Out of the box each notice uses wording built into the product. Here you can write your own wording for any of those moments, preview exactly what the resident receives, and send yourself a test. Customer experience and communications staff use it, usually with a records or IT officer looking after the letterhead.

## Getting there

1. Open **Administration** in the left menu.
2. Click **Templates (letters, resident notices, letterhead, email account)**.
3. Choose the **Notices to residents** tab.

The same screen has three other tabs: **Letters and documents**, **Letterhead** (the logo and contact details on every email) and **Email account**.

## Everyday tasks

### See which notices use your own wording

1. Open the **Notices to residents** tab.
2. Read the list. Each row is one moment the system sends a notice:
   - **When this is sent** names the moment and describes it.
   - **Module** says which part of the system sends it.
   - **Wording** says **Your own wording** or **Built-in wording**.
3. Use the column filters to find a notice by name or module.

### Write your own wording for a notice

1. Click the row, or choose **Edit wording** from its row menu.
2. Enter the **Subject line** the resident sees in their inbox.
3. Under **THE EMAIL**, build the message from blocks. Add blocks with the buttons: **+ Coloured band at the top**, **+ Heading**, **+ Paragraph**, **+ Bullet list**, **+ Details table** and **+ Small print at the bottom**.
4. Use the up and down arrows to reorder blocks and **Remove** to delete one. In a bullet list use **Add a point**; in a details table use **Add a row**.
5. To put a value such as the reference number into the text, click into the box first, then click a field under **FIELDS YOU CAN USE**. It appears as a placeholder like {{reference}}.
6. Optionally enter **One line for a text message and a phone lock screen**. Leave it empty to use the notice's own short wording.
7. Give the wording a name under **Name this wording (for your own list)**, and record **Notes (why it says what it says)**.
8. Click **Save wording**.

From the next notice onwards, residents receive your wording. A new notice starts from a sensible starting point (a greeting, the details that event supplies and a "please do not reply" line), so you are never facing an empty box.

### Preview what the resident gets

1. While editing, look at **WHAT THE RESIDENT GETS** on the right.
2. Read the subject line and the email as drawn. The preview is drawn by the same code that sends the real thing, using example values.
3. If some fields are not always filled in, tick the box to show the notice with those fields left empty. This is what a resident receives on the day the council has nothing to put in them.
4. Check the **Text message and lock screen** line under the preview.

### Send yourself a test

1. While editing, go to **Send this to yourself to check it**.
2. Enter your email address.
3. Click **Send test**.

In a test or training environment the test is held back, not sent, and the screen says it is on the withheld list.

### Go back to the built-in wording

1. Choose **Delete wording** from the row menu.
2. Read the confirmation and click **Delete the wording**.

Your heading, paragraphs and chosen details are deleted, and from the next notice onwards it goes out in the built-in wording. What you wrote is not kept.

### Change the logo and contact details on every email

1. Click **Edit the letterhead** under the preview, or open the **Letterhead** tab.
2. Under **THE TOP OF THE EMAIL**, choose **The coloured band**, **Your logo, then the band** or **Neither**, and upload a logo if needed.
3. Under **THE BOTTOM OF THE EMAIL**, fill in the name, address, phone, email, website, one more line of your own and up to eight links.
4. Click **Save letterhead**.

## Rules the system enforces

- The list of notices cannot be added to. Each row is a moment the system genuinely reaches. To tell residents something else, send it from Notifications.
- An email needs a subject line, and at least one paragraph so it says something.
- Each notice can have only one active wording. Edit the existing wording rather than creating a second.
- A field that this particular notice does not supply is named in a warning ("This field is not available on this event and will come out blank"). Use only the fields listed under **FIELDS YOU CAN USE**.
- Fields marked ° are not always filled in. The notice is still sent without them, so write a sentence that still reads when one is missing.
- The logo and contact details are part of the letterhead, not of any one notice, so someone editing a notice cannot change the council's phone number.
- Deleting your wording always puts the built-in wording back, so a notice is never left with nothing to say.

## For administrators

Access is set in **Administration**, **Users & Roles**, under **Message Templates (what our notices say)**. Read access lets someone see the list and the wording. Add or edit access lets them write wording and change the letterhead. **Send a test message to a real address** is a separate tick, because a test goes to a real mailbox through the council's real mail account.

The outgoing mail account itself is set on the **Email account** tab of the same screen.

## Frequently asked questions

**Q:** Can I add a new kind of notice to this list?
A: No. Each row is a moment the system actually sends. A row nobody's code sends would let you write wording no resident ever receives. Use Notifications to send something new.

**Q:** I deleted my wording by mistake. Can I get it back?
A: No. The wording is not kept. The notice goes back to the built-in wording, and you would need to write yours again.

**Q:** Why does the warning say a field will come out blank?
A: You used a field that this notice does not supply, often by copying wording from another notice. Replace it with one from **FIELDS YOU CAN USE**.

**Q:** What does the ° mark on a field mean?
A: The field is not always filled in. Hover over it, or read the list under the fields, to see when it is blank.

**Q:** Why can I not send a test?
A: Sending a test needs its own permission, separate from editing. Ask your administrator. In a test or training environment the test is held back rather than sent.

**Q:** Where do I change the logo at the top of the email?
A: On the **Letterhead** tab, or click **Edit the letterhead** under the preview. It is the same on every email the council sends.

**Q:** Does my wording apply to notices already sent?
A: No. It applies from the next notice onwards.

**Q:** What is the short line for?
A: It is what appears in a text message and on a phone lock screen. Leave it empty to use the notice's own short wording.

## Related

- [Notifications](notifications.md)
- [Administration](administration.md)
- [Audit Trail](audit.md)
