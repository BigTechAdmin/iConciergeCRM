# LGERP, sub-processors and where data goes

Requirements list v0.1, BR-E03 (email and SMS, and the hosting location of each sub-processor). Hosting location confirmed by BTC on 2 November 2026: all hosting is in Australia.

LGERP sends a council's data to another party only for a feature the council has configured. Everything below is off until it is set up, and a test or training environment sends nothing to any of them.

| Service | Used for | Who and where | Off by default? |
| --- | --- | --- | --- |
| **Hosting** | The LGERP servers, database and backups | BTC's hosted service, or the council's own servers for an on-premises install. Location of BTC's hosting: Australia only (confirmed by BTC) | Not applicable |
| **Email** | Notices, receipts, notifications | The council's own email: its SMTP relay, or Microsoft 365 through Microsoft Graph in the council's own tenant. A relay run by BTC can be offered instead: to be confirmed by BTC | Yes |
| **SMS** | Text message notifications | MessageMedia (Sinch), or any HTTPS gateway the council chooses, connected in Administration, GIS Integration, Text messages. Until texts are switched to live, each text is recorded against the person's communications history and not sent. The council records where its provider holds data on the same screen, and that entry is the location for this row | Yes |
| **Push notifications** | Alerts to the resident app | Apple Push Notification service and Google Firebase Cloud Messaging, which operate outside Australia. Each message carries a short title and body chosen by the council; no record or attachment is sent | Yes |
| **AI features** | AI intake (the service type and address for a resident's request), search by meaning, suggested replies, triage, the resident and staff assistants, and knowledge article drafting | The provider the council configures under AI Intake Settings. The text being worked on is sent to it: what the resident typed, or the request or article text for staff features. **Where it is processed depends on the endpoint.** Anthropic's own API (the default endpoint) is not stated by Anthropic to process in Australia, so with that endpoint AI processing is outside Australia and Anthropic is a sub-processor in this table. For processing in Australia, the council sets the endpoint to a provider's Australian regional endpoint (Anthropic states regional processing in Asia-Pacific through Amazon Bedrock and Google Vertex AI); the council records that endpoint, and its region, here. With AI off, intake matching runs on LGERP's own server and nothing leaves it | Yes |
| **Card payments** | Taking card payments | The council's own bank: BPOINT (Commonwealth Bank), PayWay (Westpac group) or NAB Transact, all in Australia. With the BPOINT payment page or PayWay, the card goes to the bank and never to LGERP | Yes |
| **Payment files** | BPAY, Australia Post and Payble settlements | The council's bank and providers, by file or webhook | Yes |
| **Address lookup** | Validating postal addresses | Australia Post, where the council enables it | Yes |
| **Maps** | Map tiles and GIS layers | The council's own GIS server, or the tile service it configures | Yes |
| **Single sign-on** | Staff sign-in | The council's own identity provider (Microsoft Entra ID) | Yes |
| **Rates notice production** | Printing and emailing rates notices | The council's notice production supplier (for example Zipform), sent a print file of each notice run: ratepayer names, postal addresses, email addresses for those who chose email, and the notice amounts. Location: to be confirmed by the council with its supplier | Yes |
| **Calendars and document library** | Appointments in hosts' Outlook calendars; copies of documents on chosen registers | The council's own Microsoft 365 tenant, through the same Graph app registration as email. A calendar entry carries the subject, time and place only. Registers about a person cannot be chosen, so no document about a resident leaves LGERP. Off until the council turns it on | Yes |
| **Contact centre** | Screen pop and call logging (CRM-01) | The council's NICE CXone tenant, which sends call events to iConciergeCRM. iConciergeCRM sends nothing to it except the replies its signed events ask for. Location: the council's CXone tenant, to be recorded by the council | Yes |
| **Email in** | Shared mailboxes read into requests and complaints (CRM-09) | The council's own Microsoft 365 tenant, through its Graph app registration | Yes |
| **Records system** | Capturing documents and correspondence to OpenText Content Manager (CRM-11) | The council's own Content Manager, through its Service API or the watched folder | Yes |
| **Outbound webhooks** | Events sent to the council's own integration endpoints (CRM-16) | Endpoints the council subscribes. Each event names the record and what changed, and no resident | Yes |
| **SAML single sign-on** | Staff sign-in (CRM-16) | The council's own SAML identity provider | Yes |

## Notification categories

Notifications are configured by category (for example service request updates, rates reminders, outages), and each category says which channels it uses: email, push and SMS. A resident chooses which categories they receive in the app.

## When this changes

BTC will tell each council before adding or changing a sub-processor that receives council data, with what changes and why.
