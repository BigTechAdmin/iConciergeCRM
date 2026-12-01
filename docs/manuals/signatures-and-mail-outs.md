# Signatures, Form Insights, Mail-out Approval and Sign-in Providers: user manual

Build 45 adds four things to modules that already exist. Documents are signed electronically from a letter template on a record. Council forms gain a signature field, drafts saved for later, analytics and processing stages. Mail-outs gain approval, a newsletter designer, tracking that is off until switched on, one-click unsubscribe, a preference centre and deliverability checks. Staff can sign in through more than one identity provider, found from their email address.

## Getting there

- **Service Requests**, then **Correspondence Templates**: the templates, the **Signing Register** and the **Signing Settings**.
- A service request, complaint or venue booking: **Letters and agreements** (on a venue booking) or the letter box on a request or complaint, with **Send for signature**.
- **My Workspace**, then **Documents to Sign**: anything waiting for your signature.
- **Forms**: open a form, then **Submissions** (with stages and signatures) and **Insights** (analytics, processing, the service level).
- **Form Builder**: the **Signature** field is in the palette.
- **Community Engagement**, then **Mail-outs & SMS**: open an email mail-out for approval, newsletter blocks, preview, test, schedule and results.
- **Community Engagement**, then **Mail-out Settings**: approval and tracking, the domain check, the suppression list and engagement.
- **Administration**, **Integrations**, **Single sign-on**: **More identity providers** and the domains for each provider.
- In the resident app, **Venue Bookings** or **My Account**, then **Documents to sign**.

## Everyday tasks

### Send a hire agreement for signature

1. Open the venue booking and go to **Letters and agreements**.
2. Choose the **Hall hire agreement** template (or another template for venue bookings) and check the preview.
3. Choose **Send for signature**. The hirer is asked first, in the app; you sign second, in **My Workspace**, **Documents to Sign**.
4. When the last person signs, a signed copy with a signature page and a certificate is filed on the booking, with the booking's other documents, and goes to the records system with them.
5. Follow it in the **Signing Register**: who has signed, who it is waiting on, every event, the document as sent and the signed copy.

### Sign a document

1. In **My Workspace**, **Documents to Sign**, open the document. It shows the PDF and who signs in what order.
2. Draw your signature with a mouse, finger or pen, or type your name.
3. Tick that this is your signature and that you agree to the document, then choose **Sign**. Choose **Decline** with a reason if you will not sign.

A resident does the same in the app, under **Documents to sign**. Someone with no account is sent their own link by email.

### Check a signed document has not changed

Open it in the **Signing Register** and choose **Check it has not changed**. The document's fingerprint and every signature in the chain are worked out again and compared with what was recorded when each person signed.

### Add a signature to a council form

1. In **Form Builder**, add a **Signature** field. It is required unless you untick it.
2. Publish the form. The person filling it in draws or types their signature and ticks to agree.
3. In **Forms**, **Submissions**, choose **Signature** on an entry to see who signed, when, from where and the record hash.

### See how a form is used

Open the form in **Forms**, then **Insights**: views, starts, saves for later, sends, the completion rate, the average time, the page and field where people most often give up, and each version against the others. Nothing here shows what anybody typed.

### Move a submission through its stages

1. On **Insights**, under **Processing**, write the stages one to a line and the service level in days, then save.
2. On **Submissions**, choose the next stage for an entry, with a note. At the last stage add the outcome; the entry is then closed.
3. **Insights** shows how many are at each stage, the average time spent there and how many met the service level.

### Get a mail-out approved and sent

1. Write the mail-out and save it. For a newsletter choose **Newsletter** and build it from blocks: heading, text, picture, button, news item and coming events.
2. Choose **Preview**, then **Send a test to the seed list**.
3. Choose **Submit for approval**. An approver approves it, or returns it with a comment.
4. Send it, or choose a time under **Send at** and **Schedule**.
5. Once sent, **Results** shows delivered, opened, clicked, bounced and unsubscribed for each list, and the click map.

### Check the council's sending domain

On **Mail-out Settings**, **Domain Check**, choose **Check the domain**. It reads the public SPF, DKIM and DMARC records and says what each means and what to fix.

## Rules the system enforces

- Signers sign in the order named. Nobody can sign out of turn, twice, after a document is withdrawn or expires, or without ticking to agree.
- A signature drawn on a screen is sent as the strokes; the council's server draws the picture from them, so what is kept is what was drawn.
- Each signature's hash covers the one before it (or the document), the signer, the time, the method, the signature, the address and the device.
- Another resident's name or address is never shown to a resident. A signing link opens only the one document it was sent for.
- A signature is never kept in a draft; it is given when the form is sent.
- With approval on, only an approved mail-out is sent or scheduled. With the two-person rule on, whoever wrote or submitted it cannot approve it. Changing an approved mail-out sends it back to draft.
- Opens and clicks are counted only while tracking is switched on, and the email then says so in its footer.
- Every mail-out carries the person's own unsubscribe and preference links, and one-click unsubscribe headers. A counted link only goes to an address the mail-out itself held.
- An address that bounces hard, bounces softly too often, is marked as spam or unsubscribes is not mailed again until it is released.
- A sign-in provider is offered only when it is switched on and fully set up. A SAML response is accepted only at its own provider's address.

## For administrators

- **Signing Settings**: signatures are captured here by default, with no outside service. Choose DocuSign or Adobe Acrobat Sign only when the council uses one; add its address, account and access token. The screen says which is in use. Reminders, the number of reminders and when a document expires are set here.
- **Mail-out Settings**: approval, the two-person rule (on once approval is used), tracking and its notice, the seed list for tests, the soft bounce limit, the bounce mailbox read through Microsoft 365, and the addresses for bounce notices from Amazon SES, SendGrid and Mailgun. Each address carries the council's private token.
- **More identity providers**: add an OpenID Connect or SAML provider for contractors, shared services or a second tenant. Each has its own button, domains, account rules and group to role mappings. Give domains to the council's own providers as well, so an email address goes straight to the right one.
- Permissions: **correspondence.templates** changes the signing settings; **community.approve** approves mail-outs; **community.send** sends, schedules, tests and changes the mail-out settings; **lowcode.edit** moves submissions and sets stages; **admin.config** manages identity providers.
- The Power BI feed has the sign_request view (no document content) and the mail-out and form views listed in the catalogue.

## Frequently asked questions

**Q: Do we need DocuSign or Adobe to use signatures?**
A: No. Signatures are captured in iConciergeCRM by default. DocuSign or Adobe is used only if you choose it in Signing Settings.

**Q: Where does the signed copy go?**
A: It is filed on the record the document was sent from, as a document of the type in Signing Settings, and reaches the records system with that record's other documents.

**Q: Can a resident see who else signed?**
A: They see each role and whether it has signed. They never see another resident's name or address. An officer's name is on the signed copy.

**Q: What if someone will not sign?**
A: They decline with a reason, the document stops, and the officer who sent it is told. Send a corrected document if needed.

**Q: Does form analytics record what people type?**
A: No. It records that the form was opened, started, which page and field were reached and that it was sent, never an answer.

**Q: Why is the two-person rule on when approval is off?**
A: It only applies once approval is switched on. It then stops anybody approving a mail-out they wrote or submitted, unless the council turns it off.

**Q: Why are opens not counted?**
A: Tracking is off until the council switches it on, and opens are counted only for mail-outs sent while it is on.

**Q: Someone bounced once and now gets nothing. Why?**
A: A hard bounce suppresses the address at once. Soft bounces suppress it after the limit in Mail-out Settings. Release it on the Suppression List once the address works again.

**Q: Which sign-in page does a contractor use?**
A: The same one. They type their email address and press Sign in with the password left empty; their domain takes them to their provider, or they choose its button.

**Q: What does the domain check change?**
A: Nothing. It reads public DNS and explains what it finds.
