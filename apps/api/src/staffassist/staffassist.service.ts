import { looksLikeEmail, contactFromEmail, contactAsDetails, EmailContact } from './staffassist-email';
import { BadRequestException, Injectable } from '@nestjs/common';
import { AiService } from '../ai/ai.service';
import { TenantService } from '../database/tenant.service';
import { permitPrefill, type Prefill } from './staffassist-permit';

/* =============================================================================
 * ASK iCONCIERGE, THE STAFF ASSISTANT (12 November, Gloria: "a wizard (AI) to
 * run across everything in the staff system to assist staff to do whatever task
 * they want ... make sure the AI assistant is covering the whole range of
 * functions in the staff system").
 *
 * WHAT IT DOES. An officer says what they want ("set up a new property at 12
 * Smith St", "levy the rates for 2027", "add a hall hire fee of $85"). The
 * assistant picks the screen that does it, from EVERY menu row the officer can
 * reach (the screen sends the list, so it can never offer a screen the officer
 * may not open), says the steps, and once the form is open, fills in the boxes
 * it can from what was said.
 *
 * WHAT IT NEVER DOES. It saves nothing, runs nothing and reads no records. This
 * service answers with a plan and with suggested values; the officer's own
 * screen applies them and the officer presses Save, with their own permissions.
 * A run that changes many records at once (a levy, an interest run, a pay run,
 * a disposal) is marked `caution`, and the screen never presses anything for it.
 *
 * WITH OR WITHOUT AN AI PROVIDER. When the council has an AI provider set up
 * (AI Intake Settings), the provider reads the request against the screen list.
 * Without one, a matcher over the screen names and a library of common tasks
 * does the same job, less flexibly, so the assistant works on every install.
 * ===========================================================================*/
export type Screen = { key: string; label: string; section: string };
export type Plan = {
  reply: string; screenKey: string | null; screenLabel: string | null; steps: string[];
  intent: 'create' | 'find' | 'run' | 'configure' | 'report' | 'other';
  caution: string | null; alternatives: Array<{ key: string; label: string; section: string }>; ai: boolean;
  /** A walkthrough across several screens, in order (practice in the test system). */
  stages?: Array<{ title: string; screenKey: string | null; screenLabel: string | null; steps: string[] }>;
  /** For a permit asked for in so many words: the type and the customer to put in the form (25). */
  prefill?: Prefill;
  /** Build 46 (X3): the details read from a pasted email, for the form filler. */
  fillText?: string;
  contact?: EmailContact;
};

/* WALKTHROUGHS (the Lockhart demonstration, 12 November: "I can actually process
   a time sheet and follow it through, process an order ... bring an invoice in
   and just do a dummy pay run"). A whole process across the screens it uses, in
   order, so a team can practise it in the test system. Each stage names the
   screen by its menu name (and module, where the name is shared). */
type Stage = { title: string; screen: RegExp; section?: RegExp; steps: string[] };
const WALKTHROUGHS: Array<{ match: RegExp; title: string; stages: Stage[] }> = [
  { match: /\b(order|requisition|purchas)\w*\b.*\b(pay|payment|invoice|bill)|\bprocure.?to.?pay\b/i, title: 'An order, from requisition to payment', stages: [
    { title: 'Raise the requisition', screen: /^Requisitions$/i, steps: ['Press + New requisition.', 'Choose the supplier, add the lines with their GL accounts, and attach the quote (drag it onto the documents area).', 'Submit it for approval.'] },
    { title: 'Approve it', screen: /^Approvals Inbox$/i, steps: ['The approver opens the requisition, checks it against their delegation and approves it.'] },
    { title: 'Issue the purchase order', screen: /^Purchase Orders$/i, steps: ['Open the order raised from the requisition and issue it to the supplier.'] },
    { title: 'Enter the supplier\'s invoice', screen: /^Bills$/i, section: /Financials/i, steps: ['Press + New bill, choose the creditor and type the invoice number and date.', 'On each line choose the purchase order it is for. One invoice can cover several orders and a line with no order.', 'Attach the invoice (drag the PDF onto the documents area) and save.'] },
    { title: 'Match it to the order', screen: /^Match Invoices$/i, steps: ['Check each line against what was ordered and received, line by line, and confirm the match.'] },
    { title: 'Pay it', screen: /^Payment Run$/i, steps: ['Start a payment run for the due date, check the bills it picked up, and approve it. In the test system nothing is sent to the bank.'] },
  ] },
  { match: /\btime\s?sheet|\bpay\s?run\b|\bpayroll\b/i, title: 'A timesheet, through to a pay run', stages: [
    { title: 'Fill in the timesheet', screen: /^Time & Attendance$/i, steps: ['Start a timesheet for the week, enter the hours against each job (and plant hours or kilometres), and submit it.'] },
    { title: 'Approve it', screen: /^Approvals$/i, section: /People/i, steps: ['The supervisor in the organisation structure approves the timesheet.'] },
    { title: 'Run the pay', screen: /^Payroll$/i, steps: ['Start a pay run for the period, preview it and check the figures, then finalise it. In the test system nothing is paid.'] },
    { title: 'Report it to the ATO', screen: /^Single Touch Payroll$/i, steps: ['Review the Single Touch Payroll lodgement for the pay run. In the test system it is not lodged.'] },
  ] },
  { match: /\binvoice\b.*\b(three|3|several|many|multiple)\b.*\borders?\b/i, title: 'One invoice matched to several orders', stages: [
    { title: 'Enter the invoice', screen: /^Bills$/i, section: /Financials/i, steps: ['Press + New bill and choose the creditor.', 'Add a line for each purchase order the invoice covers, choosing the order on each, and a line with no order for anything else.'] },
    { title: 'Match the lines', screen: /^Match Invoices$/i, steps: ['Match each line to its order, line by line.'] },
    { title: 'Approve and pay', screen: /^Bills Awaiting Approval$/i, steps: ['Approve the bill. It is paid in the next payment run.'] },
  ] },
  { match: /\b(dog|cat|animal)\b.*\b(registr|pay)|\bregist\w*\b.*\b(dog|cat|animal)/i, title: 'A dog or cat registration, with payment', stages: [
    { title: 'Register the animal', screen: /^Animal Register$/i, steps: ['Press + New animal, enter the owner, microchip number and details, and save.'] },
    { title: 'Take the fee', screen: /^Receipting$|^Cashier$/i, steps: ['Take the registration fee. The payment carries its payment type, so the bank reconciliation shows it as an animal registration.'] },
  ] },
  { match: /\blevy\b.*\b(notice|year)|\brates? (year|cycle)\b|\bannual rates\b/i, title: 'The year\'s rates, from configuration to notices', stages: [
    { title: 'Check the rates and charges', screen: /^Rates Configuration$/i, steps: ['Check each category and subcategory has its rate, base and minimum for the new year.'] },
    { title: 'Run the levy', screen: /^Levy Run$/i, steps: ['Run the preview, check the totals against the budget, then run the levy.'] },
    { title: 'Word the notice', screen: /^Rate Notice Template$/i, steps: ['Check the wording and preview it on a real notice.'] },
    { title: 'Send the notices', screen: /^Notice Dispatch$/i, steps: ['Produce the print file and email the notices of ratepayers who chose email.'] },
  ] },
  { match: /\bservice request\b.*\b(close|finish|end|complete)|\blodg\w*\b.*\bclos/i, title: 'A service request, from lodging to closing', stages: [
    { title: 'Lodge it', screen: /^Create$/i, section: /^Service Requests$/i, steps: ['Choose the type and the address, describe the problem and lodge it.'] },
    { title: 'Triage it', screen: /^Triage Queue$/i, steps: ['Check the type and priority and assign it to the right team.'] },
    { title: 'Work and close it', screen: /^My Open Service Requests$/i, steps: ['Open it, record the work, and close it. The customer is told.'] },
  ] },
];
const WALK_ASK = /\b(walk (me )?through|walkthrough|practi[cs]e|show me how|step by step|train(ing)? (on|for)|follow (it|one) through)\b/i;

/* Runs that change many records at once: the assistant explains, never presses. */
const CAUTION = /\b(levy|depreciation|interest run|direct debit run|pay ?run|payroll|disposal|destroy|write.?off|bulk|eofy|end of (financial )?year|rollover|purge|erase|erasure|delete all|notice dispatch|close the year)\b/i;

/* Common tasks, so the assistant gives proper steps without an AI provider.
   `match` finds the request; `screen` (and `section`, where a name such as
   "Bookings" or "Create" appears in several modules) finds the menu row;
   `steps` are what an officer does there. */
type Task = { match: RegExp; screen: RegExp; section?: RegExp; intent: Plan['intent']; steps: string[] };
const TASKS: Task[] = [
  /* Build 46 (demo X3): a new rates assessment. */
  { match: /\b(create|new|add|set up|raise|open)\b.{0,20}\b(rates? )?assessments?\b/i, screen: /^Assessments$/i, section: /Rates/i, intent: 'create',
    steps: ['Open Rates, Assessments and press + New assessment.', 'Choose the property (create it under Properties first if it is new), the rating category and zone, and the rateable value from the valuation.', 'Add the ratepayer from the property\'s owners, and any rebate or instalment plan.', 'Save. The first levy includes it from its effective date; a supplementary levy charges it part way through the year.'] },
  /* Changes for Claude v4 and the 13 November testing, 14a. */
  { match: /\b(duplicate|duplicated|double.?up|same) customers?\b|\bpossible duplicates?\b|\bmerge (the |these |all )?(duplicate|duplicated)\b/i, screen: /^Possible Duplicate Customers$/i, section: /Customers/i, intent: 'find',
    steps: ['Open Customers, Possible Duplicate Customers.', 'Each group is records that share an email, a mobile, a business name, or a name on the same property. Choose the record to keep and tick the records to merge into it.', 'Tick Merge this group on each group to merge (or Select all groups), untick any record to leave it out, then press Merge the ticked groups.', 'Press Not the same customer on a group that is two different people, and it is never reported again.'] },
  { match: /\b(personal information|my (own )?information|access to (my|their) (own )?(personal )?information|correct(ion)? (of|to) (my|personal) (details|information)|suppress(ion)?|withhold (my|their) (name|address)|ppip)\b/i, screen: /^Personal Information Requests$/i, section: /Privacy/i, intent: 'find',
    steps: ['Open Privacy & Erasure, Personal Information Requests.', 'Open the request and press Start. For a request to see what is held, press Answer and then Start from what the council holds, and edit the list.', 'For a correction, make the change in the record, then say what was corrected. For a withholding, say which registers; the address is then withheld from the determination register.', 'Decline with the reasons if it cannot be granted.'] },
  { match: /\b(extension of time|more time).{0,30}(fire safety|afss)|stay (of|a) (the )?(pin|penalty notice)|afss (extension|stay)\b/i, screen: /^Fire Safety Time Requests$/i, section: /Pool/i, intent: 'find',
    steps: ['Open Pool & Fire Safety, Fire Safety Time Requests.', 'Open the request, read why and what work is being done, and Grant (the date asked, or another) or Decline with reasons.', 'An extension moves the statement due date; a stay holds the penalty notice at its current stage until the date.'] },
  { match: /\b(final inspection|certificate of compliance|compliance certificate for (the )?(works|driveway|kerb))\b/i, screen: /^Final Inspections$/i, section: /Permits/i, intent: 'find',
    steps: ['Open Permits & Approvals, Final Inspections.', 'Book the inspection; the holder is told the day.', 'Record Passed (a certificate of compliance is issued and can be printed) or Not passed with what has to be fixed.'] },
  { match: /\b(change (of|in) (rating )?category|rating category (application|change)|s ?525|categoris(e|ation) (of )?land)\b/i, screen: /^Rating Classification Requests$/i, section: /Rates/i, intent: 'find',
    steps: ['Open Rates, Rating Classification Requests.', 'Open the application and read how the land is used.', 'Uphold with the date it applies from (the assessment category changes) or Reject, giving reasons either way.'] },
  { match: /\b(seniors health card|cshc|community (organisation|group) (rate )?(subsidy|rebate)|voluntary rebate|rate subsidy)\b/i, screen: /^Rebate Applications$/i, section: /Rates/i, intent: 'find',
    steps: ['Open Rates, Rebate Applications.', 'Set the rebate amount and switch it on under Classifications, then tick Offered in the app.', 'Open an application, check the card or the organisation, and Approve (the rebate goes on the assessment) or Decline with reasons.'] },
  { match: /\b(extra bin|additional bin|bigger bin|larger bin|smaller bin|bin (upgrade|downgrade|size)|return (a|an) (extra )?bin|residential (waste )?bin application)\b/i, screen: /^Bin Service Requests$/i, section: /Waste/i, intent: 'find',
    steps: ['Open Waste, Bin Service Requests.', 'Set and confirm the annual charge for an extra bin and the delivery fee.', 'Approve (the delivery fee is invoiced) or Decline; when the bin is delivered or collected, record it. Extra bins are listed for the rates levy on the same screen.'] },
  { match: /\b(nature strip (mowing|maintenance|help)|mow (the|my) nature strip|verge mowing)\b/i, screen: /^Nature Strip Help$/i, section: /Job Costing|Field Work/i, intent: 'find',
    steps: ['Open Field Work, Nature Strip Help.', 'Set and confirm how often an approved nature strip is mown.', 'Open the request, check the evidence of need, and Approve: the property goes on a recurring mowing schedule until 30 June, which raises the work orders for the crews.'] },
  { match: /\b(schedul(e|ing) (a |the )?(job|work order|visit|crew|works)|dispatch|works? board|assign (a |the )?(job|work order) to|crews?|field (officer|crew)s? (jobs|map))\b/i, screen: /^Works Scheduling$/i, section: /Job Costing|Field Work/i, intent: 'find',
    steps: ['Open Field Work, Works Scheduling.', 'Open work with nothing scheduled is listed under the board. Press Schedule, choose the officer or crew, the day, the start time and how long it takes, and add instructions.', 'The board shows each officer and crew by day, and warns when an officer is booked twice at the same time. Press a day to see its visits on a map.', 'Open a visit to move, reassign or cancel it. Set up crews with Crews.'] },
  { match: /\b(my jobs|my (work|visits|day)|today'?s jobs|jobs on (a |the )?map|field jobs|on my way|mark (a |the )?(job|visit) (complete|done))\b/i, screen: /^My Jobs$/i, section: /Job Costing|Field Work/i, intent: 'find',
    steps: ['Open Field Work, My Jobs (on a phone it fits the screen).', 'Your visits and your crew\'s for the day are on the map and in the list, in time order. Press Directions to navigate.', 'Mark each one On my way, Arrived, Pause, and Complete with a note of what was done, or Could not do it with the reason. The note goes on the job\'s field records.'] },
  { match: /\b(languages?|translat(e|ion|ions)|multilingual|arabic|chinese|vietnamese|greek|italian|korean|hindi|nepali|spanish|right to left)\b/i, screen: /^Languages$/i, section: /Administration/i, intent: 'find',
    steps: ['Open Administration, Languages.', 'Tick the languages to offer; staff and residents then choose theirs on the sign-in screen, in the account menu or in My Account.', 'Press Translate everything now to complete a language before it is offered; otherwise screens are translated the first time they are opened.', 'Use Corrections to fix any phrase (a person\'s correction always wins), and tick Reviewed once a speaker has checked the language. Translation uses the AI provider in AI Intake Settings, and only the product\'s own wording is sent.'] },
  { match: /\b(change of owner|transfer (an |the )?(animal|dog|cat)|animal (address|owner) change|microchip (verification|change|update)|permanent identification)\b/i, screen: /^Changes from the App$/i, section: /Animal/i, intent: 'find',
    steps: ['Open Companion Animals, Changes from the App.', 'A move to another of the owner\'s own properties is already done; a new owner with the app accepts a transfer there.', 'Open a request to complete it: choose the new owner, check the new address, or verify the microchip against the implanter\'s record before it replaces the one on the register.', 'A change of owner is flagged for lodgement with the state register. Decline with the reason if it cannot be made.'] },
  { match: /\b(assisted (bin|waste|collection)|carry.out (bin|service)|wheel.?out service|bins? (collected|taken) from the (house|property))\b/i, screen: /^Assisted Bin Services$/i, section: /Waste/i, intent: 'find',
    steps: ['Open Waste, Assisted Bin Services.', 'Open the request, check the reason, and Approve: the service runs for the review period set on the screen and the household is told.', 'Decline with the reason, or End a service at review.'] },
  { match: /\b(public speakers?|speak(ing)? at (a |the )?(council )?meeting|register(ed)? to speak|public forum|address (the )?council)\b/i, screen: /^Public Speakers$/i, section: /Council Meetings/i, intent: 'find',
    steps: ['Open Council Meetings, Public Speakers.', 'Residents register in the app once an agenda is published, until the cut-off set at the top of the screen.', 'Open a registration and Confirm (with the time allowed and where to go) or Decline with the reason; the speaker is told.', 'After the meeting, record who spoke and who did not attend.'] },
  { match: /\b(claims? against (the )?council|public liability claim|insurance claim|damage claim|trip and fall|pothole damage claim)\b/i, screen: /^Claims Against Council$/i, section: /People & Payroll/i, intent: 'find',
    steps: ['Open People & Payroll, Claims Against Council.', 'Open the claim, record that it is being investigated, and refer it to the insurer with the insurer\'s reference if it goes there.', 'Record the outcome (accepted, accepted in part or denied) with the reasons and any amount; the claimant is told.'] },
  { match: /\b(volunteer applications?|apply to volunteer|volunteer(ing)? programs?|bushcare volunteer)\b/i, screen: /^Volunteer Applications$/i, section: /Community Engagement/i, intent: 'find',
    steps: ['Open Community Engagement, Volunteer Applications.', 'Switch on the programs taking volunteers; only those are offered in the app.', 'Open an application and Accept (the person joins the volunteer register) or Decline with the reason.'] },
  { match: /\b(plaque nominations?|memorial plaque|commemorative plaque|nominate (a |for a )?plaque)\b/i, screen: /^Plaque Nominations$/i, section: /Community Engagement/i, intent: 'find',
    steps: ['Open Community Engagement, Plaque Nominations.', 'Move a nomination to assessing, then approve or decline it with reasons; record the installation date once the plaque is in place.'] },
  { match: /\b(impounded (goods|items?|property|vehicle|car)|release (of )?impounded|abandoned (vehicle|car) (impound|release)|shopping trolley impound)\b/i, screen: /^Impounded Goods$/i, section: /Orders & Notices/i, intent: 'find',
    steps: ['Open Orders & Notices, Impounded Goods.', 'Record what was impounded, and name the owner once known: they see it in the app and can claim it.', 'Approve the release (the release fee and storage after the first day are invoiced, or waive with a reason), then record the release once paid.', 'An unclaimed item is disposed of or sold after its holding date, with how recorded.'] },
  { match: /\b(surrender (a |my |the )?(vehicle|car)|vehicle surrenders?|unwanted (vehicle|car))\b/i, screen: /^Vehicle Surrenders$/i, section: /Orders & Notices/i, intent: 'find',
    steps: ['Open Orders & Notices, Vehicle Surrenders.', 'Open the surrender, check the owner is the registered owner, and book the collection date; the owner is told.', 'Record it collected, or decline with the reason.'] },
  { match: /\b(order(ed)? (a |the )?(certificate|603|10\.7|735a|121zp)|certificate orders?|map extract|aerial (photo|extract))\b/i, screen: /^Certificate Orders$/i, section: /Certificates/i, intent: 'find',
    steps: ['Open Certificates, Certificate Orders.', 'An order is ready once its invoice is paid. Open it and press Issue: the certificate is issued from the property record and the resident downloads it in the app.', 'A map extract is prepared and sent; record how it was sent and the resident is told.', 'Which certificates residents may order, and whether a rates certificate issues by itself once paid, are set at the top of the screen.'] },
  { match: /\b(street number(ing)?|house number(ing)?|address change|change (of |my |the )?address for (a |the )?property|new dwellings? number)\b/i, screen: /^Street Address Requests$/i, section: /Streets/i, intent: 'find',
    steps: ['Open Streets, Street Address Requests.', 'Open the request, check the consent and the plans, and press Allocate with the numbers or address; the applicant is told.', 'Update the property register from the property, using Open the property.', 'Refuse with the reasons if it cannot be allocated as asked.'] },
  { match: /\b(gipa|information access|access application|access to information|right to information|disclosure log)\b/i, screen: /^Privacy & Erasure$|^Erasure Requests$/i, section: /Privacy/i, intent: 'find',
    steps: ['Open Privacy & Erasure, then the Information Access (GIPA) tab.', 'Each application shows its due date in working days; overdue ones are marked.', 'Record consultation or an extension with its reason, then Decide with the reasons; a formal decision can carry processing hours and go on the disclosure log.', 'An internal review is decided by an officer other than the one who made the original decision. The fees and periods are set and confirmed on the same tab.'] },
  { match: /\b(review of (a |the )?(determination|decision|refusal)|reconsider (a |the )?(refusal|decision)|appeal (a |the )?(permit|refusal|tree))\b/i, screen: /^Reviews of Determination$/i, section: /Permits & Approvals/i, intent: 'find',
    steps: ['Open Permits & Approvals, Reviews of Determination.', 'Open the review, read the grounds against the original decision, and press Decide: a refusal is upheld or overturned (it goes back for assessment); conditions are upheld or varied.', 'A review is decided by an officer other than the one who made the original decision, and the reasons are sent to the applicant.', 'The review period and review fee are set at the top of the screen and confirmed before use.'] },
  { match: /\b(bond (refund|claim|back)|refund (a |the |my )?bond|claim (a |the )?bond|security deposit refund)\b/i, screen: /^Bond Refund Claims$/i, section: /Financials/i, intent: 'find',
    steps: ['Open Financials, Accounts Receivable, Bond Refund Claims.', 'Open the claim and book an inspection if the works need checking.', 'Press Raise the refund and choose the creditor to pay; confirm the bank details by calling the resident back on the number on record, never from an email.', 'A second person approves the refund on the Trust Register. Decline with the reasons if work is still outstanding.'] },
  { match: /\b(lighterage|ship.to.shore|ship calls?|freight tonnes?|consignments?|cargo|airport|aircraft|landing (charge|fee)s?|aircraft parking|mtow|community radio|radio advert(s|isement|ising)?|radio spots?)\b/i, screen: /^(Lighterage|Airport Movements|Radio Advertising)$/i, section: /Utilities, Registry & Enterprises/i, intent: 'find',
    steps: ['Lighterage: schedule the ship call, add each consignment (charged on the greater of tonnes and cubic metres), mark anything not handled as short shipped, then Complete and charge.', 'Airport Movements: record a landing with the registration, the maximum take-off weight and the operator; record the departure to charge the landing and any parking beyond the free days.', 'Radio Advertising: take a booking (it is priced by slot and spots), approve the script to charge it, and see the spots to read on any day.', 'Rates are under Setup and Maintenance, Enterprise Rates.'] },
  { match: /\b(bonded (liquor )?store|liquor bond|trade accounts?|treated timber|tanalith|timber (order|plant|yard)|orders? for collection|enterprise (price|sale)s?|monthly statement)\b/i, screen: /^(Bonded Liquor Store|Treated Timber Plant|Trade Accounts|Orders for Collection)$/i, section: /Utilities, Registry & Enterprises/i, intent: 'find',
    steps: ['The stock is held in Stores and Inventory. Under Setup and Maintenance, Enterprise Price Lists, choose each enterprise\'s store and confirm a price for each item.', 'Open Bonded Liquor Store or Treated Timber Plant and press Make a sale: choose a trade account (charged on the monthly statement) or a customer (charged straight away). The stock is issued from the store.', 'Trade Accounts opens accounts (a bonded store account names a current liquor licence), decides applications from the app, and runs the monthly statements.', 'Orders for Collection lists timber orders: mark one ready when it is made up, then Collected to issue the stock and charge it.'] },
  { match: /\b(workers'? comp(ensation)?|work(ers)? comp|injured worker|work(place)? injury claim|wage declaration|declare (the )?wages|premium (rate|adjustment)|deposit premium)\b/i, screen: /^Workers Comp (Employers|Claims)$/i, section: /Utilities, Registry & Enterprises/i, intent: 'find',
    steps: ['Open Utilities, Registry & Enterprises, Workers Comp Employers to register an employer and open its policy year on the estimated wages (the deposit premium is invoiced).', 'Once the year ends, open the employer and press Declare wages; the difference from the deposit is invoiced or credited. Wage Declarations Due lists those outstanding.', 'Claims are under Workers Comp Claims: lodge, accept or decline (with the reason), record payments, and close.', 'Rates for each industry and year, and the minimum premium, are under Setup and Maintenance, Workers Comp Rates.'] },
  { match: /\b(business names?|register a (business )?name|is (the|this|a) name (free|taken|available)|change (of )?holder|liquor licen[cs]es?|licensed premises|nominee|approved manager|liquor (inspection|breach))\b/i, screen: /^(Business Names|Liquor Licences)$/i, section: /Utilities, Registry & Enterprises/i, intent: 'find',
    steps: ['Open Utilities, Registry & Enterprises, Business Names to check a name is free, register it, decide applications made in the app, renew it or change its holder.', 'Open Liquor Licences to issue a licence, change the approved manager, add or remove conditions, and record inspections (a breach says what was found and the date to put it right by).', 'Fees, and whether an open breach stops a renewal, are under Setup and Maintenance, Registry Fees.'] },
  { match: /\b(driver'?s? licen[cs]es?|issue a licen[cs]e|licen[cs]e class|driving test|knowledge test|eyesight (test|check)|demerit points?|suspend (a |the )?licen[cs]e|photo (id|identity) card|print (the )?card)\b/i, screen: /^Driver Licences$/i, section: /Utilities, Registry & Enterprises/i, intent: 'find',
    steps: ['Open Utilities, Registry & Enterprises, Driver Licences.', 'Press Record a test or eyesight check for each test as it is taken (a class needs a passed knowledge test and driving test; a licence needs a recent eyesight check).', 'Press Issue a licence, choose the classes and term; then open it to print the card, renew, add a class, record demerit points, or suspend.', 'Photo identity cards are under Photo Identity Cards; fees and rules under Setup and Maintenance, Licensing Fees.'] },
  { match: /\b(vehicle registry|register a (car|vehicle)|rego|renew (a |the )?registration|number plates?|roadworthy|vehicle inspection|transfer (a |the )?vehicle)\b/i, screen: /^Vehicle Registry$/i, section: /Utilities, Registry & Enterprises/i, intent: 'find',
    steps: ['Open Utilities, Registry & Enterprises, Vehicle Registry, and open the vehicle (or press Add a vehicle with its VIN and registered operator).', 'Record an inspection: a registration relies on a passed inspection no older than the days the council sets.', 'Press Register (or Renew), choose the term, and choose a plate from stock if it has none. The fee goes on the operator’s account.', 'Transfer, or Cancel registration (with any refund of unused full months), from the same screen. Fees, plates and rules are under Setup and Maintenance.'] },
  { match: /\b(land titles?|title register|registered proprietors?|transfer of land|discharge (of )?mortgage|caveat|title search|lodge a dealing|dealings?)\b/i, screen: /^Land Titles Register$/i, section: /Utilities, Registry & Enterprises/i, intent: 'find',
    steps: ['Open Utilities, Registry & Enterprises, Land Titles Register, and open the title (or press Open a title to put a new one on the register).', 'Press Lodge a dealing, choose the kind (transfer, mortgage, discharge, lease, caveat and so on) and fill in the parties.', 'Open Land Dealings to examine it: requisition it if something must be put right, then Register it. Dealings on a title register in the order they were lodged.', 'Title Searches issues a certificate of the register as it stands. Fees are set and confirmed under Setup and Maintenance, Land Title Fees.'] },
  { match: /\b(utilit(y|ies) accounts?|electricity (account|bill|supply)|telephone (and internet )?account|internet account|telecom)\b/i, screen: /^Utility Accounts$/i, section: /Utilities, Registry & Enterprises/i, intent: 'find',
    steps: ['Open Utilities, Registry & Enterprises, Utility Accounts.', 'Press Lodge for a customer, choose the account and the customer, and answer its questions.', 'Open an account to approve it, add a meter reading, suspend or close it. Accounts are billed under Processing, Billing Runs.', 'A service must first be confirmed under Setup and Maintenance, Service Types (its fee, term and rules).'] },
  { match: /\b(registry (and|&) licen[cs]ing|liquor licen[cs]e|motor vehicle registration|vehicle rego|drivers? licen[cs]e|photo (id|identity) card|business name registration|land titles?|title search|workers comp(ensation)? (employer|registration))\b/i, screen: /^Registry & Licensing$/i, section: /Utilities, Registry & Enterprises/i, intent: 'find',
    steps: ['Open Utilities, Registry & Enterprises, Registry & Licensing.', 'Press Lodge for a customer, choose the registration or licence and the customer, and answer its questions.', 'Open a record to approve or decline it, renew it, suspend or cancel it.', 'Renewals coming up are listed under Due for Renewal.'] },
  { match: /\b(council enterprises?)/i, screen: /^Council Enterprises$/i, section: /Utilities, Registry & Enterprises/i, intent: 'find',
    steps: ['Open Utilities, Registry & Enterprises, Council Enterprises.', 'Press Lodge for a customer, choose the service and answer its questions.', 'Open a record to approve it and raise its charge on the customer\'s account.'] },
  { match: /\b(bill|billing run|charge) (the )?(electricity|telephone|telecom|utility|accounts?)\b|\butilit(y|ies) billing\b/i, screen: /^Billing Runs$/i, section: /Utilities, Registry & Enterprises/i, intent: 'run',
    steps: ['Open Utilities, Registry & Enterprises, Processing, Billing Runs.', 'Choose the account service and the period, then press Preview the run.', 'Check each account: the charge for the period and the units used from the readings.', 'Press Bill to raise one invoice per account on each customer\'s account. A service is billed for a period once.'] },
  /* The Market Leadership Requirements, 13e. */
  { match: /\bai (governance|use register|register|risk|review)\b|\b(triage accuracy|australian.hosted|data (residency|sovereignty)|where (the|our) (ai|data) (is|goes))\b|\bai\b.*\b(australia|audit (and|&) risk)\b/i, screen: /^AI Intake Settings$/i, section: /Service Requests/i, intent: 'configure',
    steps: ['Open Service Requests, AI Intake Settings, and scroll to AI governance.', 'The register lists every AI use: what is sent, how a person checks the result and how often it was used. Press Record a review for each, with who, when and the risk.', 'Under Where the data goes, say where the provider keeps the data and tick Only use an Australian-hosted provider to stop anything being sent otherwise.', 'Triage accuracy shows how often officers accepted the AI\'s suggestions against the on-device rules.'] },
  { match: /\b(recovery point|rpo|point in time (recovery|restore)|wal archiving|continuous archiving|lose (an hour|a day))\b/i, screen: /^System Health$/i, section: /Administration/i, intent: 'run',
    steps: ['Open Administration, System Health, and look at Restore tests.', 'Continuous archiving says whether the one hour recovery point is being met, and when the database last archived its log.', 'If it is off, the person who looks after the database server runs deploy/lgerp-wal-archiving.sh enable and then basebackup (RUNBOOK.md section 7.4a).'] },
  /* The Market Leadership Requirements, 13d. */
  { match: /\bstate (rules|pack)s?\b|\bpractitioner check\b|\b(victoria|victorian|queensland|south australia|western australia|tasmania|northern territory)\b.*\b(rules|council|levy|fines|rating)\b|\b(esvf|emergency services and volunteers fund|emergency management levy|fire service contribution|sper|fines victoria)\b/i, screen: /^Council Identity$/i, section: /Administration/i, intent: 'configure',
    steps: ['Open Administration, Council Identity and choose the council\'s state (or load the state configuration pack below it).', 'Under State rules, read each area: rating, the state levy on the rate notice, the valuation file, unpaid fines, animal law, the records authority and the annual statements.', 'Each area is awaiting a practitioner check. When the rates, compliance, records or finance practitioner has read it against the law in force, press Record a check and enter who, when and their reference.', 'The levy line on the rate notice and the default fines agency follow the state; rates, levies and fees themselves stay the council\'s own figures.'] },
  /* The Market Leadership Requirements, 13c. */
  { match: /\b(community strategic plan|csp|delivery program|operational plan|integrated planning|ip ?& ?r|ipr|council plan|lgprf|six.?monthly (progress )?report)\b/i, screen: /^Integrated Planning & Reporting$/i, section: /Council Meetings/i, intent: 'configure',
    steps: ['Open Council Meetings, Integrated Planning & Reporting.', 'Press + New plan and choose the Community Strategic Plan, Delivery Program, Operational Plan (or the Victorian Council Plan).', 'Add the outcomes and strategies, then the principal activities and actions under them, each with its owner, due date, budget and measures.', 'Add a reporting period (for example July to December), record each action\'s status, per cent complete and each measure\'s actual, then close the period and download the progress report.'] },
  { match: /\b(offline|no signal|in the field|on (a|my) (phone|tablet|ipad))\b.*\binspect\w*|\binspect\w*\b.*\b(offline|no signal|in the field|phone|tablet|ipad)\b|\bfield (inspection|capture)s?\b/i, screen: /^Field Inspections$/i, section: /Field Inspections/i, intent: 'run',
    steps: ['Open Field Inspections on the phone or tablet while there is a connection, so the work list is kept on the device.', 'Choose a visit, record the result and what was found, and add photographs. The location is taken from the device.', 'Keep working with no signal: captures are kept on the device and sent when it is back online.', 'Building and ranger results are filed into their records straight away; food, pool and fire safety visits wait on Field Captures for the office to finish.'] },
  { match: /\bfield captures?\b.*\b(wait|office|finish|queue)\w*|\b(finish|file)\b.*\bfield captures?\b/i, screen: /^Field Captures$/i, section: /Field Inspections/i, intent: 'run',
    steps: ['Open Field Inspections, Field Captures.', 'Open each photograph and read what the inspector found.', 'Record the inspection in the premises or certificate\'s own screen, then press Finished in its own screen.'] },
  { match: /\b(genesys|teams phone|microsoft teams)\b.*\b(call|phone|contact centre|screen pop|connect)\w*|\b(contact centre|screen pop)\b.*\b(genesys|teams)\b/i, screen: /^Contact Centre$/i, section: /Service Requests/i, intent: 'configure',
    steps: ['Open Service Requests, Contact Centre, and its settings.', 'Choose the Platform: NICE CXone, Genesys Cloud or Microsoft Teams Phone.', 'Enter the client id and secret (and the region for Genesys, or the Microsoft Entra tenant id for Teams), tick Connected and Save, then press Test connection.', 'Call events posted to the council\'s events address open the caller\'s customer record on the agent\'s screen.'] },
  { match: /\bpower ?bi\b|\bpower query\b|\bdata warehouse\b|\breporting (views?|feed)\b/i, screen: /^API Clients & Webhooks$/i, section: /Administration/i, intent: 'configure',
    steps: ['Open Administration, API Clients & Webhooks, and the Reporting views tab.', 'Press Download the Power BI script and paste it into Power BI Desktop\'s Advanced Editor; set ServerName and DatabaseName and sign in as the read-only reporting login.', 'For a data warehouse, pull only what changed each night from /api/integration/reporting/<view>/feed?since=<time>, page by page with nextAfter.'] },
  /* The Market Leadership Requirements, 13b. */
  { match: /\b(revenue nsw|enforcement agency|fines? (referral|enforcement))\b|\b(pet registry|companion animals? register)\b.*\b(connect|send|set up)\b|\bplanning portal\b.*\b(send|back|outbound|determination)s?\b|\b(send|outbound|determinations?)\b.*\bback\b.*\bplanning portal\b|\b(speech to text|transcri\w*)\b.*\b(connect|set up|service|provider)\b|\boutside connections?\b/i, screen: /^All Integrations$/i, intent: 'configure',
    steps: ['Open Administration, All Integrations.', 'Choose the connection: NSW Planning Portal (sending back), Fines enforcement referral, Pet Registry or Meeting speech to text.', 'Press Change the settings, enter the address and credential the agency gave the council, tick Send, and Save. Press Check the connection.', 'Each message is then sent as it happens, with the agency\'s reference recorded on the record; refusals and failures are listed under What has been sent, with Send again.'] },
  { match: /\bpet registry file\b|\bregistry (file|export|import)\b/i, screen: /^Annual Return$/i, section: /Companion Animals/i, intent: 'run',
    steps: ['Open Companion Animals, Annual Return.', 'Press Download the Pet Registry file.', 'Import it into the Pet Registry, then record each lodgement against the animal. With the Pet Registry connection on, lodgements are sent as they happen instead.'] },
  { match: /\baasb ?1058\b|\bcapital grant\b|\bunspent capital\b/i, screen: /^Grants Register$/i, intent: 'configure',
    steps: ['Open Financials, Grants Register and add or open the grant.', 'Choose Capital and tick "To build or buy an asset the council will control (AASB 1058)".', 'Money received is held in account 2460 and recognised as income as expenditure on the asset is recorded. The grant shows what is recognised and what is still held.'] },
  { match: /\bpermissible income\b|\bspecial schedule 1\b|\bcrown land adjustment\b|\bcatch.?up\b.*\brat(e|es|ing)\b/i, screen: /^Permissible Income & SPFS$/i, intent: 'configure',
    steps: ['Open Financials, Permissible Income & SPFS.', 'Press "Enter the council\'s figures for this schedule".', 'Enter the notional income, valuation adjustment, special variation, Crown land adjustment, last year\'s catch-up or excess and the valuation objections, and Save. The schedule shows what carries forward.'] },
  { match: /\bfund\b.*\b(bill|invoice|payable)s?\b|\b(bill|invoice|payable)s?\b.*\bfund\b/i, screen: /^Bills$/i, section: /Financials/i, intent: 'create',
    steps: ['Open Accounts Payable, Bills and press + New bill.', 'On each line choose the Fund (General, Water, Sewer or Domestic Waste), or leave it to the account\'s fund.', 'Save. A line in another fund is balanced through that fund\'s interfund accounts, so the special purpose statements match by fund.'] },
  { match: /\b(new|add|create|set ?up)\b.*\bpropert(y|ies)\b|\bpropert(y|ies)\b.*\b(new|add|create)\b/i, screen: /^(Search )?Propert(y|ies)$/i, intent: 'create',
    steps: ['Open Properties.', 'Press + New Property (or Create).', 'Choose the street and suburb, then the house number and any unit.', 'Add the lot and plan if you have them.', 'Check the details and press Save.'] },
  { match: /\b(new|add|create)\s+(an?\s+)?(new\s+)?(customer|ratepayer|resident|contact)\b/i, screen: /^Create Customer$/i, intent: 'create',
    steps: ['Open Create Customer.', 'Enter the name, then the email and mobile.', 'Add the postal address.', 'Press Save. Link the customer to a property from the customer\'s record if they own one.'] },
  { match: /\blevy\b|\braise (the )?rates\b/i, screen: /^Levy Run$/i, intent: 'run',
    steps: ['Open Levy Run.', 'Choose the rating year and check its rates and charges are set up (Rates Configuration).', 'Run the preview and check the totals against the budget.', 'Only then press Run. This raises rates on every assessment, so check the preview first.'] },
  { match: /\b(new|add|create)\b.*\bvenue|\bvenue\b.*\b(new|add|create)\b|\bnew (hall|field|park|oval)\b/i, screen: /^Master Venues & Fields$/i, intent: 'create',
    steps: ['Open Master Venues & Fields.', 'Press + New.', 'Enter the name, type, address and capacity.', 'Set the hours and the fees it can be hired for.', 'Press Save.'] },
  { match: /^(?!.*\bfees?\b)(?:.*\b(hire|book|booking)\b.*\b(hall|oval|field|venue|park|room|court)\b|.*\b(hall|oval|field|venue|court)\b.*\b(hire|booking)\b)/i, screen: /^Bookings$/i, section: /Venues/i, intent: 'create',
    steps: ['Open Venues & Fields, Bookings.', 'Press + New booking.', 'Choose the venue or field, the hirer and the dates and times.', 'Check the fees it works out, then press Save.'] },
  { match: /\b(new|add|create)\b.*\bfees?\b|\bfees?\b.*\b(new|add|create)\b|\bcharge\b.*\b(new|add)\b/i, screen: /^Fees$/i, intent: 'create',
    steps: ['Open Fees (under Fees & Charges).', 'Press + New fee.', 'Enter the fee code, the name and the amount for this financial year.', 'Choose whether GST applies and the GL account.', 'Press Save.'] },
  { match: /\bprocess(es)?\b|\bprocedure\b|\bworkflow map\b/i, screen: /^(Process Mapping|Process Library|Processes|Process Register|New Process|Process Maps?)$/i, intent: 'create',
    steps: ['Open Process Mapping.', 'Press + New process, or describe the process and let the AI draft the map.', 'Check each step, who does it and the records it creates.', 'Save the draft, then send it for review.'] },
  { match: /\bwaste\b.*\b(type|booking type)\b|\bbooking type\b/i, screen: /^Booking Types$/i, section: /Waste/i, intent: 'configure',
    steps: ['Open Booking Types (Waste Bookings).', 'Press + New type.', 'Enter the name, free collections a year and the fee beyond that, or tick Unlimited bookings at no extra cost.', 'Add any custom questions and their choices.', 'Press Save.'] },
  { match: /\bbook\b.*\b(waste|collection|hard waste|bulky|kerbside)\b/i, screen: /^Bookings$/i, section: /Waste/i, intent: 'create',
    steps: ['Open Waste Bookings, Bookings.', 'Press + New booking and choose the resident and the property.', 'Pick a collection day and type, then the items.', 'Press Book.'] },
  { match: /\b(new|log|lodge|create|raise)\b.*\b(service request|request|complaint|pothole|crm)\b|\bpothole\b|\btree (removal|lopping|pruning)\b/i, screen: /^(Create|New Service Request|Log a Request)$/i, section: /^Service Requests$/i, intent: 'create',
    steps: ['Open Service Requests, Create.', 'Choose the request type and the address.', 'Describe the problem and add the customer.', 'Press Lodge.'] },
  { match: /\b(new|create|raise)\b.*\b(invoice|debtor)\b/i, screen: /^Invoices$/i, intent: 'create',
    steps: ['Open Accounts Receivable, Invoices.', 'Press + New invoice.', 'Choose the debtor, then add the lines and GST.', 'Press Save, then Issue.'] },
  { match: /\b(purchase order|requisition|\bPO\b)/i, screen: /^(Requisitions|Purchase Orders)$/i, intent: 'create',
    steps: ['Open Procurement, Requisitions.', 'Press + New requisition.', 'Choose the supplier, add the lines and the GL account.', 'Submit it for approval. The purchase order is raised once it is approved.'] },
  { match: /\b(new|add|create)\b.*\b(employee|staff member)\b/i, screen: /^Employees$/i, intent: 'create',
    steps: ['Open People & Payroll, Employees.', 'Press + New employee.', 'Enter the name, position, start date and pay details.', 'Press Save.'] },
  { match: /\bparking permit\b|\bpermit\b.*\bpark/i, screen: /^Parking Permits$/i, intent: 'create',
    steps: ['Open Parking Permits.', 'Press + New permit.', 'Choose the permit area, the resident, the address and the vehicle.', 'Check the address can hold another permit, then press Save.'] },
  { match: /\bpermit\b/i, screen: /^All Permits$/i, intent: 'create',
    steps: ['Open Permits & Approvals, All Permits.', 'Press + New permit.', 'Choose the permit type, the applicant and the address.', 'Press Save, then issue it once approved.'] },
  { match: /\b603\b/i, screen: /^Section 603 Certificates$/i, intent: 'create',
    steps: ['Open Section 603 Certificates.', 'Find the assessment.', 'Enter the applicant and press Issue. The fee comes from the fees and charges.'] },
  { match: /\bcertificate|\b10\.7\b|\b721\b/i, screen: /^Issue a Certificate$/i, intent: 'create',
    steps: ['Open Issue a Certificate.', 'Find the property.', 'Choose the certificate type and the applicant.', 'Press Issue. The fee comes from the fees and charges.'] },
  { match: /\b(dog|cat|pet|animal|microchip)\b/i, screen: /^Animal Register$/i, intent: 'create',
    steps: ['Open Companion Animals, Animal Register.', 'Press + New animal, or find the animal by microchip number.', 'Enter the owner, the address and the animal\'s details.', 'Press Save, then take the registration fee.'] },
  { match: /\b(receipt|take a payment|payment at the counter|cashier)\b/i, screen: /^Receipting$/i, intent: 'create',
    steps: ['Open Receipting.', 'Find the assessment, debtor or booking being paid.', 'Enter the amount and how it was paid.', 'Press Save to issue the receipt.'] },
  { match: /\bpay\b.*\b(supplier|creditor|bill|invoice)\b/i, screen: /^Bills$/i, section: /Financials/i, intent: 'create',
    steps: ['Open Accounts Payable, Bills.', 'Press + New bill and choose the creditor.', 'Enter the invoice number, date, lines and GL accounts, matching the purchase order if there is one.', 'Press Save and send it for approval. It is paid in the next Payment Run.'] },
  { match: /\binterest\b.*\b(off|hold|stop|suspend|waive|free|grace)\b|\b(stop|turn off|switch off|hold)\b.*\binterest\b/i, screen: /^Assessments$/i, section: /^Rates$/i, intent: 'configure',
    steps: ['Open Rates, Assessments and open the assessment.', 'Under Interest holds press "Switch interest off for a period".', 'Give the dates (or the number of days) and the reason, and save. The interest run leaves those days out.', 'For every assessment at once, use Rates Configuration, Interest, "Interest free periods for every assessment".'] },
  { match: /\bsplit\b.*\bassessment|\bassessment\b.*\bsplit/i, screen: /^Assessments$/i, section: /^Rates$/i, intent: 'configure',
    steps: ['Open Rates, Assessments and open the assessment.', 'Under Split this assessment, tick the parcels that move to the new assessment.', 'Set its rateable value (or leave it to be shared by land area) and the days interest is off on both.', 'Press Split it, then raise the new assessment\'s charges or adjust by supplementary levy.'] },
  { match: /\blink(ed)?\b.*\bassessments?\b|\bone payment\b.*\b(several|many|multiple|across)\b|\bfarm(er|s)?\b.*\bassessments?\b/i, screen: /^Assessments$/i, section: /^Rates$/i, intent: 'configure',
    steps: ['Open Rates, Assessments and open one of the assessments.', 'Under Linked assessments press "+ Link with other assessments", name the group and add the others by number.', 'To take one payment for all of them, press "Take one payment for the group", check how it is shared, then receipt it.'] },
  { match: /\bconservation\b|\bpart(ly)? exempt\b|\bpartial exemption\b/i, screen: /^Assessments$/i, section: /^Rates$/i, intent: 'configure',
    steps: ['Open Rates, Assessments and open the assessment.', 'Under Part of the land exempt, record the area under the agreement and the whole area (or the share), and the agreement reference.', 'The ad valorem rate is charged on the rest at the next levy or when the charges are raised again.'] },
  { match: /\binter.?fund\b|\bdue (to|from)\b.*\bfund\b|\bsewer fund\b|\bwater fund\b/i, screen: /^Funds$/i, intent: 'configure',
    steps: ['Open Financials, Funds.', 'Under Interfund accounts, set the pair of accounts for each fund.', 'Put accounts into their fund on the Chart of Accounts (Fund). A journal with lines in two funds is then balanced through the interfund accounts automatically.'] },
  { match: /\beway\b|\bbendigo\b|\bpayment gateway\b/i, screen: /^Payment Gateways$/i, intent: 'configure',
    steps: ['Open Administration, Integrations, Payment Gateways.', 'Choose the gateway (eWAY for Bendigo Bank), enter the API key, password and the council\'s web address.', 'Press Test the connection, then leave it in simulator mode until the bank\'s sandbox has been tried.'] },
  { match: /\brevalu\w*\b.*\b(class|sheet|spreadsheet|csv|batch)|\bvaluation sheet\b/i, screen: /^Asset Classes$/i, intent: 'run',
    steps: ['Open Assets, Asset Classes.', 'Under Revalue a class from a spreadsheet, choose the class and download its sheet.', 'Fill in New Fair Value (and unit rate or condition where you have them), load it back, preview, then revalue.'] },
  { match: /\broad (asset|segment)s?\b|\bunit rates?\b|\bchainage\b/i, screen: /^Asset Register$/i, intent: 'configure',
    steps: ['Open Assets, Asset Register and open the road.', 'Under Road and linear detail, add the length, width, surface, hierarchy, start and end (with coordinates) and the unit rate.', 'The replacement cost becomes the quantity times the rate.'] },
  { match: /\b(records management|document|edrms|trim|archive)\b/i, screen: /^Records & Classification$/i, intent: 'find',
    steps: ['Open Information Management, Records & Classification.', 'Search for the record, or add a new one with its classification.', 'Attach the document and press Save.'] },
  { match: /\b(street|road|lane)\b/i, screen: /^Search Suburbs$/i, intent: 'configure',
    steps: ['Open Suburbs, Search Suburbs.', 'Open the suburb, then its streets.', 'Press + New street, enter the name and type (Street, Road, Lane), and press Save. A new street can also be added from the property form.'] },
  { match: /\bdepreciat/i, screen: /^Depreciation Run$/i, intent: 'run',
    steps: ['Open Assets, Depreciation Run.', 'Choose the period and run the preview.', 'Check the totals by asset class.', 'Only then press Run. It posts depreciation for every asset.'] },
  { match: /\b(supplier|creditor|vendor)\b/i, screen: /^Creditors$/i, intent: 'create',
    steps: ['Open Accounts Payable, Creditors.', 'Press + New creditor.', 'Enter the name, ABN, bank details and payment terms.', 'Press Save. A second officer checks new bank details.'] },
  { match: /\b(report|export|graph|chart)\b(?! of accounts)/i, screen: /^Query Builder$/i, intent: 'report',
    steps: ['Open Reporting, Query Builder for a new list, or Reports to run one.', 'Choose the data source and the columns.', 'Group or chart it if you need totals.', 'Use Excel, PDF or CSV to export it.'] },
  { match: /\b(user|role|permission|access)\b/i, screen: /^Users & Roles$/i, intent: 'configure',
    steps: ['Open Users & Roles.', 'Press + New user, or open the role to change what it can do.', 'Choose the role and press Save.'] },
];

/* The words officers use for things the menu calls something else. Each word
   in a request also counts as the words it maps to, so "register a dog" finds
   Companion Animals and "add a supplier" finds Creditors. */
const SYNONYMS: Record<string, string> = {
  dog: 'animal companion', cat: 'animal companion', pet: 'animal companion', microchip: 'animal', pound: 'pound animal',
  rego: 'registration', burial: 'interment cemetery', bury: 'interment cemetery', grave: 'plot grave cemetery', funeral: 'interment cemetery',
  hall: 'venue', oval: 'venue field', park: 'venue', room: 'venue', court: 'venue', hire: 'venue booking', sport: 'field venue',
  supplier: 'creditor', vendor: 'creditor', pay: 'payment', receipt: 'receipting', cashier: 'receipting cashier',
  staff: 'employee', worker: 'employee', timesheet: 'time attendance', holiday: 'public holiday', leave: 'leave',
  gl: 'chart account ledger', ledger: 'ledger journal', gst: 'bas gst', tax: 'bas gst', logo: 'council identity', branding: 'council identity theme',
  email: 'microsoft 365 integration', sms: 'sms integration', privacy: 'erasure', complaint: 'complaints feedback', feedback: 'complaints feedback',
  da: 'development application', da_: 'development', building: 'construction certificate', planning: 'development application',
  pensioner: 'hardship remission exemption', concession: 'hardship remission', valuation: 'vg supplementary', owner: 'notification extract',
  ownership: 'notification extract', vehicle: 'fleet register', car: 'fleet', truck: 'fleet', plant: 'fleet', inventory: 'stores catalogue stock', stock: 'stores stock',
  tree: 'create request', pothole: 'create request', graffiti: 'create request', dumping: 'create request', noise: 'create request',
  pool: 'swimming pool', fire: 'fire safety', fine: 'penalty infringement', infringement: 'penalty infringement', ticket: 'penalty notice',
  councillor: 'councillor request', meeting: 'meetings agenda', agenda: 'meetings agenda', minute: 'meetings', water: 'water billing', meter: 'readings',
  letter: 'templates correspondence', template: 'templates', document: 'records', record: 'records', archive: 'records archive',
  asset: 'asset register', depreciation: 'depreciation run', budget: 'budget', grant: 'grants register', contract: 'contracts register contract',
  tender: 'tenders quotes', quote: 'tenders quotes', invoice: 'invoices', bill: 'bills', debt: 'debt recovery arrears', overdue: 'arrears aged',
  interest: 'interest run', notice: 'notice', street: 'suburb', road: 'suburb', suburb: 'suburb', job: 'jobs work orders', work: 'work orders',
  process: 'process mapping', log: 'audit trail', audit: 'audit trail', pay_run: 'payroll payment run', wage: 'payroll', salary: 'payroll salary',
};
const GENERIC = /^(dashboard|register|create|search|settings|reports?|reporting|bookings|configure fields|import \/ export|configuration|payments|receipts|bills|notifications|reminders)$/i;

const STOP = new Set('a an the to of for and or in on at with my our new add create set up please i want need how do can you me some this that is be where find'.split(' '));
const words = (s: string) => String(s || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((w) => w && !STOP.has(w));
const stem = (w: string) => w.replace(/(ies)$/, 'y').replace(/(ing|ed|es|s)$/, '');
const norm = (s: string) => ` ${String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;

@Injectable()
export class StaffAssistService {
  constructor(private readonly ai: AiService, private readonly tenant: TenantService) {}

  private clean(body: any): { message: string; screens: Screen[]; current: string | null } {
    const message = String(body?.message || '').trim().slice(0, 4000);
    if (!message) throw new BadRequestException('Tell me what you want to do.');
    const screens: Screen[] = (Array.isArray(body?.screens) ? body.screens : []).slice(0, 1500)
      .map((s: any) => ({ key: String(s?.key || '').slice(0, 120), label: String(s?.label || '').slice(0, 160), section: String(s?.section || '').slice(0, 120) }))
      .filter((s: Screen) => s.key && s.label);
    return { message, screens, current: body?.current ? String(body.current).slice(0, 120) : null };
  }

  /** The plan: which screen, what to do there, and how careful to be. */
  async plan(council: string, body: any): Promise<Plan> {
    const { message, screens } = this.clean(body);
    const caution = CAUTION.test(message)
      ? 'This changes many records at once. I will take you to the screen and explain it, but you run it yourself after checking the preview.' : null;
    /* Build 46 (demo X3): an email pasted in to make a customer from. */
    if (looksLikeEmail(message) && !/\b(request|complaint|permit)\b.*\bfrom (this|the) email\b/i.test(message)) {
      const create = screens.find((s) => /^Create Customer$/i.test(s.label)) || screens.find((s) => /^Customers?$/i.test(s.label) && /Customer/i.test(s.section));
      const contact = contactFromEmail(message);
      if (create && (contact.email || contact.lastName)) {
        const found = [contact.firstName && contact.lastName ? `${contact.firstName} ${contact.lastName}` : contact.firstName || contact.lastName, contact.email, contact.mobile || contact.phone, contact.address].filter(Boolean).join(', ');
        return { reply: `I read ${found} from the email. I will open Create Customer and fill those in for you to check. Search the register first if they may already be a customer.`,
          screenKey: create.key, screenLabel: create.label, intent: 'create', caution: null, alternatives: [], ai: false,
          steps: ['Check each box against the email: names in a signature are not always the sender.', 'Search Customers for the email address first, so the same person is not added twice.', 'Press Save yourself.'],
          fillText: contactAsDetails(contact), contact };
      }
    }
    const walk = this.walkthrough(message, screens);
    if (walk) return walk;
    /* A permit asked for in so many words ("a filming permit for Gloria Jean"):
       straight to Lodge a permit, with the type chosen and the customer searched
       for. The officer picks the customer and presses Lodge themselves. */
    const types = await this.tenant.query<any>(council, `SELECT name FROM property.permit_type WHERE is_active ORDER BY name`).catch(() => [] as any[]);
    const pf = permitPrefill(message, types.map((t: any) => String(t.name)));
    const permits = pf && screens.find((s) => /^All Permits$/i.test(s.label) && /Permits/i.test(s.section));
    if (pf && permits) {
      const steps = ['Lodge a permit opens with ' + (pf.permitType ? `${pf.permitType} chosen` : 'the permit type to choose') + '.', pf.customer ? `Pick ${pf.customer} from the customer search (or create them if they are not there).` : 'Search for the applicant in the customer register.', 'Fill in the questions for that type, then press Lodge permit yourself.'];
      const reply = pf.permitType ? `I will open Lodge a permit with ${pf.permitType}${pf.customer ? ` and look up ${pf.customer}` : ''}.` : `There is no switched-on permit type matching that, so choose the type in Lodge a permit${pf.customer ? ` and pick ${pf.customer}` : ''}. A type can be switched on under Configure Permit Types.`;
      return { reply, screenKey: permits.key, screenLabel: permits.label, steps, intent: 'create', caution: null, alternatives: [], ai: false, prefill: pf };
    }
    const local = this.localPlan(message, screens);
    if (!(await this.ai.isConfigured(council).catch(() => false))) return { ...local, caution: local.caution || caution };

    const list = screens.map((s) => `${s.key} | ${s.section} > ${s.label}`).join('\n');
    const system = 'You are iConcierge, the assistant inside a council\'s staff system (an ERP for an Australian local council). '
      + 'An officer tells you what they want to do. Choose the ONE screen from the list that does it, and write short, practical steps for that screen. '
      + 'Use Australian English. Never invent a screen that is not in the list. You cannot save or run anything yourself; the officer does. '
      + 'Answer ONLY with JSON: {"screenKey": "<key from the list or null>", "intent": "create|find|run|configure|report|other", '
      + '"reply": "<one or two friendly sentences>", "steps": ["<step>", "..."], "alternatives": ["<key>", "<key>"]}';
    const user = `Screens the officer can open (key | menu > screen):\n${list}\n\nThe officer says: "${message}"`;
    const out = await this.ai.completeJson<any>(council, system, user, { maxTokens: 900 }).catch(() => null);
    const pick = out && screens.find((s) => s.key === out.screenKey);
    if (!out || (!pick && out.screenKey)) return { ...local, caution: local.caution || caution };
    const alts = (Array.isArray(out.alternatives) ? out.alternatives : []).map((k: any) => screens.find((s) => s.key === k)).filter(Boolean).slice(0, 3) as Screen[];
    const steps = (Array.isArray(out.steps) ? out.steps : []).map((x: any) => String(x).slice(0, 300)).filter(Boolean).slice(0, 10);
    return {
      reply: String(out.reply || (pick ? `${pick.label} is where that is done.` : 'I could not find a screen for that.')).slice(0, 600),
      screenKey: pick ? pick.key : null, screenLabel: pick ? pick.label : null,
      steps: steps.length ? steps : local.steps,
      intent: ['create', 'find', 'run', 'configure', 'report', 'other'].includes(out.intent) ? out.intent : local.intent,
      caution: caution || (out.intent === 'run' ? 'This runs over many records. Check the preview before you run it.' : null),
      alternatives: alts, ai: true,
    };
  }

  /** A walkthrough across several screens, when one is asked for and fits. */
  walkthrough(message: string, screens: Screen[]): Plan | null {
    if (!WALK_ASK.test(message)) return null;
    const w = WALKTHROUGHS.find((x) => x.match.test(message));
    if (!w) return null;
    const stages = w.stages.map((st) => {
      const sc = screens.find((s) => st.screen.test(s.label) && (!st.section || st.section.test(s.section)));
      return { title: st.title, screenKey: sc ? sc.key : null, screenLabel: sc ? sc.label : null, steps: st.steps };
    });
    const first = stages.find((x) => x.screenKey);
    return {
      reply: `${w.title}. Here are the stages in order; open each one when you get to it. It is safe to practise this in the test system.`,
      screenKey: null, screenLabel: null, steps: [], intent: 'other', caution: null, alternatives: [], ai: false,
      stages: first ? stages : stages.map((x) => ({ ...x })),
    };
  }

  /** Without an AI provider: the task library first, then the best-named screen. */
  localPlan(message: string, screens: Screen[]): Plan {
    const said = norm(message);
    // 1. A screen named in so many words ("chart of accounts", "rate notice template").
    const named = screens
      .filter((s) => !GENERIC.test(s.label) && words(s.label).length >= 1 && norm(s.label).trim().length >= 6 && said.includes(norm(s.label)))
      .sort((x, y) => y.label.length - x.label.length)[0];
    // 2. A common task.
    const task = TASKS.find((t) => t.match.test(message) && screens.some((s) => t.screen.test(s.label) && (!t.section || t.section.test(s.section))));
    // A one-word screen name in passing ("accounts") gives way to a task that matched.
    const namedWins = !!named && (!task || words(named.label).length >= 2);
    let pick: Screen | undefined = (namedWins ? named : undefined) || (task ? screens.find((s) => task.screen.test(s.label) && (!task.section || task.section.test(s.section))) : undefined);
    // 3. Otherwise the best-named screen, counting the officer's own words for things.
    const base = words(message).map(stem);
    const extra = base.flatMap((w) => (SYNONYMS[w] ? SYNONYMS[w].split(' ').map(stem) : []));
    const scored = screens.map((s) => {
      const lw = words(s.label).map(stem), sw = words(s.section).map(stem);
      let score = 0;
      const hit = (w: string, weight: number) => {
        if (lw.includes(w)) score += 3 * weight; else if (w.length > 2 && lw.some((x) => x.length > 2 && (x.startsWith(w) || w.startsWith(x)))) score += 1.5 * weight;
        if (sw.includes(w)) score += 1.5 * weight;
      };
      for (const w of base) hit(w, 1);
      for (const w of extra) if (!base.includes(w)) hit(w, 0.8);
      if (lw.length && lw.every((x) => base.includes(x) || extra.includes(x))) score += 2;
      if (GENERIC.test(s.label) && !lw.some((x) => base.includes(x))) score -= 1;
      if (/^(new|create|add)\b/i.test(s.label) && /\b(new|create|add|set ?up|log|lodge|raise)\b/i.test(message)) score += 0.5;
      return { s, score };
    }).filter((x) => x.score > 1).sort((a, b) => b.score - a.score);
    if (!pick && scored.length) pick = scored[0].s;
    const useTask = !!(task && pick && task.screen.test(pick.label) && (!task.section || task.section.test(pick.section)));
    const intent: Plan['intent'] = useTask ? task!.intent
      : (pick && /\brun\b/i.test(pick.label)) || CAUTION.test(message) ? 'run'
      : /\b(new|add|create|set ?up|lodge|raise|book|register|issue)\b/i.test(message) ? 'create'
      : /\b(find|search|look up|where|show)\b/i.test(message) ? 'find' : /\b(report|list|export)\b/i.test(message) ? 'report'
      : pick && /(settings|configur|template|types?$)/i.test(pick.label) ? 'configure' : 'other';
    const steps = (useTask ? task!.steps : null) || (pick ? [
      `Open ${pick.label}${pick.section ? ` (${pick.section})` : ''}.`,
      intent === 'create' ? 'Press the + New (or Create) button at the top of the screen.' : 'Use the filters at the top of the list to find what you need.',
      intent === 'create' ? 'Fill in the details. I can fill in what you told me: press "Fill in the form" once it is open.' : 'Open the record to see or change it.',
      intent === 'create' ? 'Check everything, then press Save.' : 'Use Excel, PDF or CSV above the list to export it.',
    ] : []);
    return {
      reply: pick ? `${pick.label}${pick.section ? `, under ${pick.section},` : ''} is where that is done.` : 'I could not match that to a screen. Try different words, or name the module (for example Rates, Waste, Venues).',
      screenKey: pick ? pick.key : null, screenLabel: pick ? pick.label : null, steps, intent,
      caution: CAUTION.test(message) ? 'This changes many records at once. I will take you to the screen and explain it, but you run it yourself after checking the preview.' : null,
      alternatives: scored.filter((x) => x.s !== pick).slice(0, 3).map((x) => x.s), ai: false,
    };
  }

  /** Values for the boxes on the open form, from what the officer said. */
  async fill(council: string, body: any): Promise<{ values: Record<string, string>; ai: boolean }> {
    const message = String(body?.message || '').trim().slice(0, 1000);
    const fields: Array<{ id: string; label: string; type: string; options?: string[] }> = (Array.isArray(body?.fields) ? body.fields : []).slice(0, 80)
      .map((f: any) => ({ id: String(f?.id || '').slice(0, 80), label: String(f?.label || '').slice(0, 120), type: String(f?.type || 'text').slice(0, 20),
        options: Array.isArray(f?.options) ? f.options.slice(0, 60).map((o: any) => String(o).slice(0, 80)) : undefined }))
      .filter((f: any) => f.id && f.label);
    if (!message || !fields.length) return { values: {}, ai: false };
    if (await this.ai.isConfigured(council).catch(() => false)) {
      const system = 'You fill in a form in a council\'s staff system from what an officer said. Only fill a field when the officer clearly gave its value; '
        + 'leave everything else out. For a field with options, answer with one of the options exactly. Dates as DD/MM/YYYY. Money as a plain number. '
        + 'Answer ONLY with JSON: {"<field id>": "<value>", ...}';
      const user = `Fields:\n${fields.map((f) => `${f.id} | ${f.label} | ${f.type}${f.options ? ` | options: ${f.options.join('; ')}` : ''}`).join('\n')}\n\nThe officer said: "${message}"`;
      const out = await this.ai.completeJson<Record<string, any>>(council, system, user, { maxTokens: 700 }).catch(() => null);
      if (out && typeof out === 'object') {
        const values: Record<string, string> = {};
        for (const f of fields) {
          const v = out[f.id]; if (v == null || String(v).trim() === '') continue;
          const s = String(v).slice(0, 500);
          if (f.options && !f.options.includes(s)) { const m = f.options.find((o) => o.toLowerCase() === s.toLowerCase()); if (m) values[f.id] = m; continue; }
          values[f.id] = s;
        }
        return { values, ai: true };
      }
    }
    return { values: this.localFill(message, fields), ai: false };
  }

  /** Without an AI provider: the values an officer typically states plainly. */
  localFill(message: string, fields: Array<{ id: string; label: string; type: string; options?: string[] }>): Record<string, string> {
    const out: Record<string, string> = {};
    const email = message.match(/[\w.+-]+@[\w-]+\.[\w.-]+/)?.[0];
    const phone = message.match(/(?:\+?61|0)[2-478](?:[ -]?\d){8}/)?.[0];
    const money = message.match(/\$\s?(\d[\d,]*(?:\.\d{1,2})?)/)?.[1]?.replace(/,/g, '');
    const date = message.match(/\b(\d{1,2})[/-](\d{1,2})[/-](\d{4})\b/);
    const address = message.match(/\b(\d+[A-Za-z]?(?:\/\d+)?\s+[A-Z][a-zA-Z]+(?:\s+[A-Z][a-zA-Z]+)*\s+(?:St|Street|Rd|Road|Ave|Avenue|Pde|Parade|Cres|Crescent|Dr|Drive|Pl|Place|Ct|Court|Way|Lane|Ln|Hwy|Highway|Cl|Close|Tce|Terrace))\b/)?.[1];
    const named = message.match(/\b(?:called|named|name is|name)\s+["']?([A-Z][\w&' -]{1,60}?)["']?(?=[,.]|\s+(?:at|for|with|on|of)\b|$)/)?.[1];
    for (const f of fields) {
      const l = f.label.toLowerCase();
      // "Label: value" or "label is value", said in so many words.
      const said = message.match(new RegExp(`${f.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*(?:is|=|:)\\s*([^,.;]+)`, 'i'))?.[1]?.trim();
      let v: string | undefined = said;
      const isName = /\bname\b|^title\b/.test(l);
      if (!v && isName) v = named;
      else if (!v && /e-?mail/.test(l)) v = email;
      else if (!v && /(mobile|phone)/.test(l)) v = phone;
      else if (!v && /(amount|fee|price|cost|charge|rate \(\$\)|\(\$\))/.test(l) && f.type !== 'select') v = money;
      else if (!v && /(date|from|start)/.test(l) && date) v = `${date[1].padStart(2, '0')}/${date[2].padStart(2, '0')}/${date[3]}`;
      else if (!v && /(address|street|location)/.test(l)) v = address;
      if (!v) continue;
      if (f.options) { const m = f.options.find((o) => o.toLowerCase() === v!.toLowerCase()) || f.options.find((o) => o.toLowerCase().includes(v!.toLowerCase())); if (!m) continue; v = m; }
      out[f.id] = v;
    }
    return out;
  }
}
