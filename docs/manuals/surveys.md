# Surveys and Sub-brands: user manual

Customer experience surveys and the council's other brands are in **Community Engagement**. A survey here can be any length, sent by a public link, a QR code, email, SMS, the portal and the resident app, or automatically after a service. It is separate from the short survey sent after a service request is finalised (set up under Service Requests) and from a consultation's own survey (under Consultations).

## Getting there

- **Community Engagement**, then **Surveys**: the list of surveys, the question library, reporting across every survey, and the survey settings.
- Open a survey to reach its tabs: **Details**, **Questions**, **Preview**, **Distribute**, **Results** and **Responses**.
- **Community Engagement**, then **Sub-brands**: the council's other brands and who manages them.
- **Community Engagement**, then **Segments** and **Mail-outs & SMS**: a list or a mail-out can belong to a sub-brand.
- In the resident app, **Consultations**, then **Surveys**.

## Everyday tasks

### Build a survey

1. On **Surveys**, choose **New survey** and give it a title. It starts as a draft with one empty page.
2. On **Details**, write the introduction and the thank you message, choose one page at a time or every question on one page, choose whether responses are anonymous or kept with the person, and add other languages by code (for example zh, ar, vi).
3. On **Questions**, add questions to each page, or take them from the library. Each question has a type: rating scale, Net Promoter Score, single choice, multiple choice, matrix, ranking, free text, date, file upload or location pin.
4. A section heading on a question starts a section of the page there.
5. To show a question only when an earlier answer says so, add a condition under **Show this question only when**.
6. To skip ahead after a page, add a rule under **After this page**: when an answer says so, go to a later page or to the end.
7. To use an earlier answer in later wording, put its code in double braces, for example "Why did you give a score of {{NPS}}?".
8. Choose **Save the questions**, look at **Preview** on a phone and a desktop, then **Open the survey**.

### Send a survey

- **Public link and QR code**: on **Distribute**, copy the link or the embed code for a web page, and download the QR code as a PNG or an SVG for print.
- **Portal and app**: tick them on **Details**.
- **Invitations**: on **Distribute**, choose email or SMS, tick the lists, or type addresses. Each person gets their own link, and nobody already invited is invited again.
- **After a service**: add a trigger for a finalised request, a completed booking, an issued permit or a submitted form. Choose a sample and how many days before the same person can be asked again. Triggers run once they are switched on in **Survey Settings**.
- **Reminders**: people who were invited and have not answered are reminded after the number of days in **Survey Settings**.

### Read the results

1. On **Results**, filter by service, request type, team, suburb, ward, channel, period or an answer to a single choice question.
2. The tiles give responses, the response rate, the completion rate, the Net Promoter Score and the average time.
3. Each question has its own summary. Free text shows positive, neutral and negative counts; choose **Read the comments and themes** to read them.
4. Choose **Score the comments** to score any not yet scored. Each score says which engine produced it.
5. **Export to Excel** or **Export to CSV** gives one row per response and one column per question.
6. **Responses** lists each response; on a signed-in survey it names the respondent and the request or booking it was about.

### Set up a sub-brand

1. On **Sub-brands**, choose **Add a brand**.
2. Give it a name, a short code, its colours, logo, sender name and address, where replies go, and its email header and footer.
3. Add message templates if it has standard wording.
4. Tick the officers who manage only this brand. They then see this brand's lists, mail-outs and surveys and nothing else.

### Send a newsletter for a sub-brand

1. On **Segments**, make the brand's list and choose the brand.
2. On **Mail-outs & SMS**, choose **New mail-out**, choose **Newsletter** and the brand, and pick the brand's list.
3. Send it. With live sending on, each email goes out with the brand's logo, colours, header, footer and sender.

## Rules the system enforces

- A question can depend only on questions asked before it, and a skip rule can only go forward, so a survey can always be finished.
- Each question has its own code, used by logic, piping and the report.
- A question that has been answered is retired, not deleted, when it is taken out, and its answers stay in the results. Its type cannot change.
- A survey with responses cannot go back to draft; close it instead.
- Every page is checked by the council's server: a required question that shows must be answered, and an answer to a question that did not show is dropped.
- On an anonymous survey no person is kept with a response. An invitation is linked only while it is being answered, then the link is cut.
- A signed-in survey can be answered once per person.
- An invitation, a reminder and a mail-out go through the council's email and SMS settings; a test system sends nothing and records each as withheld.
- A brand's manager cannot see or send to the council's corporate lists, and cannot aim a mail-out at the whole register.
- Scripts, event handlers and pictures from elsewhere are taken out of a brand's email header and footer.

## For administrators

- **Survey Settings** switches triggers on, sets reminders, chooses how comments are scored, lists the languages offered and records which suburb is in which ward.
- Comments are scored by the council's AI provider when it is switched on in AI Intake Settings and allowed (including the rule that data stays in Australia). Otherwise the on-platform word list scores them. Every AI call is in the AI use register.
- Permissions: **community.surveys** designs surveys and exports responses; **community.send** sends invitations and runs triggers; **community.brands** sets up sub-brands and their managers.
- With Microsoft 365 email, the council's app registration must be allowed to send as each brand's sender address.
- The answers, responses and invitations are in the Power BI feed as the svy_answer, svy_response and svy_invitation views. Free text is not in the feed, only its sentiment.

## Frequently asked questions

**Q: How is this different from the survey after a service request?**
A: That survey is five fixed questions sent when a request is finalised. This one is any survey you build. If both are used for finalised requests, the same person may be asked twice.

**Q: Can a resident answer in their own language?**
A: Yes. Add the language on Details and translate the wording. The resident chooses the language; anything not translated shows in English.

**Q: Is an anonymous survey really anonymous?**
A: Yes. No person is kept with the response, and the link to the invitation that led to it is cut when it is finished. The service, request type, team and suburb are kept for the report.

**Q: Why does a response show which request it was about?**
A: Only on a signed-in survey, where answers are kept with the person. An anonymous survey keeps the kind of service but not the record.

**Q: What does the response rate count?**
A: Responses from invitations, divided by invitations sent. Answers from the public link and QR code count as responses but not in the rate, because nobody was invited.

**Q: Can I change a question after people have answered?**
A: You can change its wording. Its type cannot change, and taking it out retires it so its answers stay.

**Q: Who can see a gallery's newsletter list?**
A: The gallery's managers, and officers who manage every brand. Nobody limited to another brand sees it.

**Q: Which engine scored a comment?**
A: Each score says: the council's AI provider, with its model, or the on-platform word list.

**Q: Why was an invitation withheld?**
A: The system is a test system, email or SMS is not set up, or texts are in simulator mode. The reason is on the invitation.
