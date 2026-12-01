/* =============================================================================
 * THE FOUR THINGS A COUNCIL BROUGHT WITH THEM AND COULD NOT LOAD.
 *
 * An audit of a clean install — migrations plus reference seed, no
 * demonstration data — against the thirty-six wizard steps turned up a short
 * list of things a council HAS, in bulk, in its old system, and that no
 * template could carry. Each one is here, and each one was a different kind of
 * hole.
 *
 *   1.65  customer_contacts   The partner, the agent, the person to ring about
 *                             the property. The register exists, the Customer
 *                             360 screen shows it, the erasure plan destroys it
 *                             — and the only way to fill it was by hand, one
 *                             contact at a time.
 *
 *   2.2   direct_debits       Every mandate a council holds against a rates
 *                             account. Day one after a cutover, a council that
 *                             could not load these has either re-keyed four
 *                             thousand sets of bank details or stopped taking
 *                             direct debits.
 *
 *   3.1   ar_invoices         What the sundry-debtor balance is MADE OF. The
 *   4.1   ap_invoices         debtor and creditor templates take one opening
 *                             balance each, which is a fine cutover and is not
 *                             an aged one: a council that cannot see which
 *                             invoice is ninety days old cannot chase it, and
 *                             the dunning run has nothing to act on.
 *
 * ---- THE RULE THEY ALL SHARE -------------------------------------------------
 *
 * None of these invents anything. A contact belongs to a customer that was
 * loaded; a mandate belongs to an assessment and a customer that were loaded;
 * an invoice belongs to a debtor or a creditor that was loaded. Where the file
 * names something that is not there, the row is refused with the name it used,
 * because the alternative — creating it — is how a typo becomes a second
 * customer that somebody finds a year later.
 *
 * ---- AND THE ONE THAT IS A PRIVACY DECISION ---------------------------------
 *
 * The direct debit template asks for the LAST FOUR DIGITS of the account
 * number and refuses anything longer. The product does not store a resident's
 * full bank account number anywhere — the portal says so on the screen where a
 * resident types one — and a migration is the one moment when somebody would
 * hand it four thousand of them in a spreadsheet. A loader that accepted the
 * whole number would quietly make the product's promise untrue, in bulk, on
 * day one.
 * ===========================================================================*/
import { BadRequestException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type {
  ApplyOutcome, LoaderContext, LoaderDefinition, MappedRow, PrepareResult,
} from './loader.types';
import type { FinanceService } from '../finance/finance.service';
import { CREDITORS, SUNDRY_DEBTORS, dateCell, lookupIndex, moneyCell, tieToControl } from './loaders';

import { round2 } from '../common/money';
/** Who the counter calls when they cannot reach the ratepayer. Free text in the
 *  column, because a council's words for it are the council's. */
const CONTACT_KINDS = ['additional', 'contact', 'agent', 'emergency', 'authorised', 'carer', 'executor'] as const;


/* A fixed list of values as a lookup index, so the mapping screen OFFERS them
   as a dropdown rather than leaving an operator to guess and be refused on
   load. cutovertest holds the rule that every value a lookup field offers is
   one it accepts, and a field with no `accepts` offers nothing — which is how
   the first version of these two was caught. */
const fixedIndex = (values: readonly string[], source: string) =>
  lookupIndex(values.map((v) => ({ id: v, code: v, label: v })), source);

const FREQUENCIES = ['weekly', 'fortnightly', 'monthly', 'quarterly', 'annual'] as const;

/** Six digits, however the council writes them. */
function bsbOrRefuse(raw: string): string {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length !== 6) {
    throw new BadRequestException(
      `"${raw}" is not a BSB. A BSB is six digits, written 062-000 or 062000. `
      + 'A mandate with no BSB can never be presented to a bank, so it is refused here rather than filed and found at the first debit run.');
  }
  return `${digits.slice(0, 3)}-${digits.slice(3)}`;
}

/**
 * The last four digits of an account number, and nothing longer.
 *
 * See the header. This is the one field in the whole wizard that refuses a
 * value for being TOO COMPLETE, and the refusal says why, because an operator
 * who is told only "invalid" will go and find a way to make it fit.
 */
function lastFourOrRefuse(raw: string): string {
  const digits = String(raw || '').replace(/\D/g, '');
  if (!digits) throw new BadRequestException('Account Number (last 4 digits) is required — a mandate with no account is not a mandate.');
  if (digits.length > 4) {
    throw new BadRequestException(
      `"${raw}" looks like a whole account number. LGERP never stores a full bank account number, for anybody, so this column takes the LAST FOUR DIGITS only `
      + `(for this value, ${digits.slice(-4)}). Trim the column in your extract and load it again — the bank holds the rest, which is where it belongs.`);
  }
  return digits.padStart(4, '0');
}

/**
 * A mandate can say annually; a payment SCHEDULE cannot.
 *
 * `payment_arrangement.frequency` takes four values and annual is not one of
 * them, because the rates run has no annual step. The resident app already
 * makes exactly this translation on exactly this pair of records, with the same
 * reasoning: quarterly is the closest schedule the run understands, and the
 * mandate keeps the word the council used. The alternative is widening a
 * constraint on the table that moves a ratepayer's money, to add a step the
 * code that reads it does not implement.
 */
const scheduleFrequency = (f: string) => (f === 'annual' ? 'quarterly' : f);

function oneOf(raw: string, allowed: readonly string[], label: string): string | null {
  if (!raw) return null;
  const v = raw.trim().toLowerCase();
  const hit = allowed.find((a) => a === v);
  if (!hit) {
    throw new BadRequestException(
      `"${raw}" is not one of the values ${label} takes. The list is: ${allowed.join(', ')}.`);
  }
  return hit;
}

/* =============================================================================
 *  The four loaders
 * ===========================================================================*/
export function cutoverExtraLoaders(finance: FinanceService): LoaderDefinition[] {
  return [customerContacts(), directDebits(), arInvoices(finance), apInvoices(finance)];
}

/* ---- 1.65  The other people on a customer's record ------------------------ */
function customerContacts(): LoaderDefinition {
  return {
    key: 'customer_contacts', module: 'customers', label: 'Additional Customer Contacts', order: 1.65,
    table: 'property.customer_contact', dependsOn: ['customer'],
    naturalKey: {
      field: 'customerNumber', label: 'Customer + Contact Name',
      describe: 'One named contact on one customer. Those two together are what makes re-loading a corrected file a correction rather than a second copy of every contact, because this register has no identifier of its own.',
    },
    guidance: 'Load Customers first — every row here names one by the number you loaded it under.\n\n'
      + 'These are OTHER PEOPLE: a ratepayer\'s partner, the agent who manages the property, the person to ring in an emergency. '
      + 'They are third parties who have not asked the council for anything, so load only the contacts the council actually needs to do its work, '
      + 'and nothing about them beyond a name, how to reach them and what they are to the customer. '
      + 'They are erased with the customer when a privacy request is carried out.',
    fields: [
      { code: 'customerNumber', label: 'Customer Number', required: true,
        aliases: ['customer', 'ratepayerNumber', 'accountNumber'],
        hint: 'Must already be loaded — load Customers first' },
      { code: 'name', label: 'Contact Name', required: true, aliases: ['contactName', 'fullName'] },
      { code: 'relationship', label: 'Relationship', aliases: ['relation'],
        hint: 'How a person would say it: Partner, Managing Agent, Son, Executor' },
      { code: 'kind', label: 'Kind', kind: 'lookup',
        accepts: () => Promise.resolve(fixedIndex(CONTACT_KINDS, 'the kinds of contact this register holds')),
        hint: 'Blank is an ordinary contact' },
      { code: 'phone', label: 'Phone' },
      { code: 'email', label: 'Email' },
      { code: 'notes', label: 'Notes', hint: 'What an officer needs to know before ringing them' },
    ],
    sample: ['C000412', 'Margaret Whitlam', 'Partner', 'contact', '02 9000 1234', 'm.whitlam@example.com', 'Deals with all rates correspondence'],

    prepare: async () => ({ customers: new Map<string, string>() }),

    validate: async (ctx: LoaderContext, row: MappedRow, prep: PrepareResult) => {
      const number = ctx.cell(row, 'customerNumber');
      if (!number) throw new BadRequestException('Customer Number is required — a contact has to belong to somebody');
      const name = ctx.cell(row, 'name');
      if (!name) throw new BadRequestException('Contact Name is required — a contact with no name is a row nobody can use');

      const key = number.toLowerCase();
      let customerId = prep.customers.get(key) ?? null;
      if (!customerId) {
        const r = (await ctx.c.query(
          `SELECT id FROM property.customer WHERE lower(customer_number)=$1 OR lower(legacy_ref)=$1 LIMIT 1`, [key])).rows[0];
        if (!r) throw new BadRequestException(`No customer carries the number "${number}" — load Customers before their contacts`);
        customerId = r.id as string;
        prep.customers.set(key, customerId);
      }

      const kind = oneOf(ctx.cell(row, 'kind'), CONTACT_KINDS, 'Kind');
      return {
        line: row.line,
        naturalKey: `${customerId}|${name.toLowerCase()}`,
        data: {
          customerId, name, kind: kind || 'additional',
          relationship: ctx.cell(row, 'relationship') || null,
          phone: ctx.cell(row, 'phone') || null,
          email: ctx.cell(row, 'email') || null,
          notes: ctx.cell(row, 'notes') || null,
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT u.key AS k, cc.id
           FROM unnest($1::text[]) AS u(key)
           JOIN property.customer_contact cc
             ON cc.customer_id::text || '|' || lower(cc.name) = u.key`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, _prep, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.customer_contact
                SET kind=$2, relationship=COALESCE($3, relationship), phone=COALESCE($4, phone),
                    email=COALESCE($5, email), notes=COALESCE($6, notes), is_active=true, updated_at=now()
              WHERE id=$1`,
            [id, r.data.kind, r.data.relationship, r.data.phone, r.data.email, r.data.notes]);
          ctx.record('property.customer_contact', id, 'update');
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const newId = randomUUID();
        await ctx.c.query(
          `INSERT INTO property.customer_contact (id, customer_id, kind, name, relationship, phone, email, notes, is_active)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,true)`,
          [newId, r.data.customerId, r.data.kind, r.data.name, r.data.relationship, r.data.phone, r.data.email, r.data.notes]);
        ctx.record('property.customer_contact', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: r.naturalKey! });
      }
      return out;
    },
  };
}

/* ---- 2.2  The mandates a council already holds ---------------------------- */
function directDebits(): LoaderDefinition {
  return {
    key: 'direct_debits', module: 'rates', label: 'Direct Debit Mandates', order: 2.2,
    table: 'property.customer_direct_debit', dependsOn: ['customer', 'assessments'],
    naturalKey: {
      field: 'assessmentNumber', label: 'Assessment + account',
      describe: 'One mandate on one rates account. Re-loading a corrected file updates the mandate rather than adding a second one against the same account.',
    },
    guidance: 'Load Customers and Rate Assessments first.\n\n'
      + 'A mandate on its own takes no money. Each row here creates BOTH the mandate and the payment arrangement behind it, '
      + 'because a bank account filed against an account with no schedule attached is the fault this product has already had once: '
      + 'it appears in no staff queue, debits nothing, and the screen says the council will be in touch.\n\n'
      + 'THE ACCOUNT NUMBER COLUMN TAKES THE LAST FOUR DIGITS ONLY. LGERP does not store a full bank account number for anybody, '
      + 'and a load is the one moment somebody might hand it thousands of them. Trim the column before you load it.\n\n'
      + 'Check with the council\'s bank before relying on a migrated mandate: a direct debit authority is given to an organisation under a service agreement, '
      + 'and whether it survives a change of system is a question for them, not for this screen.',
    fields: [
      { code: 'assessmentNumber', label: 'Assessment Number', required: true,
        aliases: ['assessment', 'rateAccount', 'propertyAccount'],
        hint: 'The rates account the debit pays' },
      { code: 'customerNumber', label: 'Customer Number', required: true,
        aliases: ['customer', 'payer', 'ratepayerNumber'],
        hint: 'Whose bank account it is. Must already be loaded.' },
      { code: 'accountHolder', label: 'Account Holder', required: true,
        hint: 'The name on the bank account, which is not always the ratepayer' },
      { code: 'bankName', label: 'Bank' },
      { code: 'bsb', label: 'BSB', required: true, hint: 'Six digits: 062-000' },
      { code: 'accountLast4', label: 'Account Number (last 4 digits)', required: true,
        aliases: ['accountMasked', 'accountNumber'],
        hint: 'LAST FOUR DIGITS ONLY. A longer value is refused.' },
      { code: 'frequency', label: 'Frequency', kind: 'lookup',
        accepts: () => Promise.resolve(fixedIndex(FREQUENCIES, 'how often a debit is taken')),
        hint: 'Defaults to fortnightly' },
      { code: 'amount', label: 'Amount Per Payment', kind: 'money', required: true,
        hint: 'What is taken each time. A mandate with no amount takes nothing.' },
      { code: 'nextDueDate', label: 'Next Debit Date', kind: 'date',
        hint: 'When the next debit falls due. Blank means the council sets it before the first run.' },
      { code: 'reference', label: 'Reference', hint: 'What appears on the ratepayer\'s bank statement' },
    ],
    sample: ['A-10045', 'C000412', 'J & M Whitlam', 'Commonwealth Bank', '062-000', '5678', 'fortnightly', '103.15', '12/11/2026', 'RATES A-10045'],

    prepare: async () => ({ customers: new Map<string, string>(), assessments: new Map<string, { id: string; propertyId: string | null }>() }),

    validate: async (ctx: LoaderContext, row: MappedRow, prep: PrepareResult) => {
      const assessmentNumber = ctx.cell(row, 'assessmentNumber');
      if (!assessmentNumber) throw new BadRequestException('Assessment Number is required — a rates direct debit has to pay an account');
      const customerNumber = ctx.cell(row, 'customerNumber');
      if (!customerNumber) throw new BadRequestException('Customer Number is required — somebody owns the bank account');
      const holder = ctx.cell(row, 'accountHolder');
      if (!holder) throw new BadRequestException('Account Holder is required — a bank will not accept a debit with no name on it');

      const aKey = assessmentNumber.toLowerCase();
      let assessment = prep.assessments.get(aKey) ?? null;
      if (!assessment) {
        const r = (await ctx.c.query(
          `SELECT ra.id, (SELECT rap.property_id FROM property.rate_assessment_property rap
                           WHERE rap.assessment_id = ra.id ORDER BY rap.is_primary DESC NULLS LAST LIMIT 1) AS property_id
             FROM property.rate_assessment ra WHERE lower(ra.assessment_number)=$1 LIMIT 1`, [aKey])).rows[0];
        if (!r) throw new BadRequestException(`No rate assessment carries the number "${assessmentNumber}" — load Rate Assessments before the mandates`);
        assessment = { id: r.id as string, propertyId: (r.property_id as string) ?? null };
        prep.assessments.set(aKey, assessment);
      }

      const cKey = customerNumber.toLowerCase();
      let customerId = prep.customers.get(cKey) ?? null;
      if (!customerId) {
        const r = (await ctx.c.query(
          `SELECT id FROM property.customer WHERE lower(customer_number)=$1 OR lower(legacy_ref)=$1 LIMIT 1`, [cKey])).rows[0];
        if (!r) throw new BadRequestException(`No customer carries the number "${customerNumber}" — load Customers before the mandates`);
        customerId = r.id as string;
        prep.customers.set(cKey, customerId);
      }

      const amount = moneyCell(ctx, row, 'amount', 'Amount Per Payment');
      if (!(Number(amount) > 0)) {
        throw new BadRequestException(
          'Amount Per Payment has to be more than nothing. A mandate loaded with no amount is filed against the account, '
          + 'appears in no queue and takes no money, while the ratepayer believes their rates are being paid.');
      }

      return {
        line: row.line,
        naturalKey: `${assessment.id}|${lastFourOrRefuse(ctx.cell(row, 'accountLast4'))}`,
        data: {
          assessmentId: assessment.id,
          propertyId: assessment.propertyId,
          customerId,
          holder,
          bankName: ctx.cell(row, 'bankName') || null,
          bsb: bsbOrRefuse(ctx.cell(row, 'bsb')),
          last4: lastFourOrRefuse(ctx.cell(row, 'accountLast4')),
          frequency: oneOf(ctx.cell(row, 'frequency'), FREQUENCIES, 'Frequency') || 'fortnightly',
          amount,
          nextDue: dateCell(ctx, row, 'nextDueDate', 'Next Debit Date'),
          reference: ctx.cell(row, 'reference') || null,
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT u.key AS k, dd.id
           FROM unnest($1::text[]) AS u(key)
           JOIN property.payment_arrangement pa ON true
           JOIN property.customer_direct_debit dd ON dd.arrangement_id = pa.id
          WHERE pa.assessment_id::text || '|' || right(coalesce(dd.account_masked,''), 4) = u.key`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, _prep, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const masked = `****${d.last4}`;
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.customer_direct_debit
                SET customer_id=$2, bank_name=COALESCE($3, bank_name), account_holder=$4, bsb=$5,
                    frequency=$6, amount=$7, status='active', updated_at=now()
              WHERE id=$1`,
            [id, d.customerId, d.bankName, d.holder, d.bsb, d.frequency, d.amount]);
          await ctx.c.query(
            `UPDATE property.payment_arrangement
                SET amount=$2, frequency=$3, next_due_date=COALESCE($4, next_due_date),
                    bank_account_name=$5, bank_bsb=$6, bank_account_masked=$7, reference=COALESCE($8, reference), updated_at=now()
              WHERE id = (SELECT arrangement_id FROM property.customer_direct_debit WHERE id=$1)`,
            [id, d.amount, scheduleFrequency(d.frequency), d.nextDue, d.holder, d.bsb, masked, d.reference]);
          ctx.record('property.customer_direct_debit', id, 'update');
          out.push({ line: r.line, action: 'update', id });
          continue;
        }

        /* THE ARRANGEMENT FIRST, because it is the thing that takes the money,
           and the mandate points at it. `source` says where it came from, so an
           officer looking at a schedule nobody in the office set up can see it
           arrived with the data load. */
        const arrangementId = (await ctx.c.query(
          `INSERT INTO property.payment_arrangement
             (assessment_id, kind, status, amount, frequency, start_date, next_due_date,
              bank_account_name, bank_bsb, bank_account_masked, reference, notes, source)
           VALUES ($1,'direct_debit','active',$2,$3, COALESCE($4::date, CURRENT_DATE), $4::date,
                   $5,$6,$7,$8,'Loaded from the previous system at cutover','migration')
           RETURNING id`,
          [d.assessmentId, d.amount, scheduleFrequency(d.frequency), d.nextDue, d.holder, d.bsb, masked, d.reference])).rows[0].id;
        ctx.record('property.payment_arrangement', arrangementId, 'insert');

        const newId = randomUUID();
        await ctx.c.query(
          `INSERT INTO property.customer_direct_debit
             (id, customer_id, property_id, bank_name, account_holder, bsb, account_masked, frequency, amount, status, arrangement_id, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'active',$10,$11)`,
          [newId, d.customerId, d.propertyId, d.bankName, d.holder, d.bsb, masked, d.frequency, d.amount, arrangementId, ctx.userId]);
        ctx.record('property.customer_direct_debit', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: r.naturalKey! });
      }
      return out;
    },

    report: async (ctx) => {
      const r = (await ctx.c.query(
        `SELECT count(*)::int AS n, COALESCE(sum(pa.amount),0) AS total
           FROM property.payment_arrangement pa
          WHERE pa.source='migration' AND pa.status='active'`)).rows[0];
      return {
        checks: [{
          key: 'dd.loaded', label: 'Mandates that will actually take money',
          state: Number(r.n) > 0 ? 'ok' : 'warn',
          detail: Number(r.n) > 0
            ? `${r.n} mandate(s) loaded, each with a payment arrangement behind it, totalling $${Number(r.total).toFixed(2)} per run.`
            : 'No mandate was loaded, so nothing will be debited.',
        }],
      };
    },
  };
}

/* ---- 3.1 / 4.1  What the balance is made of ------------------------------- */

/** The two invoice loaders differ in four names and nothing else, so they are
 *  one function. Writing them twice is how the second one stops matching the
 *  first the next time somebody fixes a refusal. */
function invoiceLoader(finance: FinanceService, o: {
  key: string; module: string; label: string; order: number; dependsOn: string[];
  table: string; party: 'debtor' | 'creditor';
  partyTable: string; partyNumberColumn: string; partyLabel: string;
  numberColumn: string; numberLabel: string; control: string;
  txnTable: string; txnPartyColumn: string;
  side: 'debit' | 'credit'; what: string;
}): LoaderDefinition {
  return {
    key: o.key, module: o.module, label: o.label, order: o.order, table: o.table, dependsOn: o.dependsOn,
    tiesToAccount: o.control,
    naturalKey: {
      field: 'invoiceNumber', label: o.numberLabel,
      describe: `The ${o.numberLabel.toLowerCase()} as your system wrote it. Kept, so a corrected file re-loads as a correction and so an officer looking at an ageing report sees the number the other party already has.`,
    },
    guidance: `Load ${o.partyLabel} first.\n\n`
      + `This is OPTIONAL and it is an alternative, not an addition. The ${o.partyLabel} template takes one opening balance per ${o.party}, `
      + 'which is a clean cutover and is not an aged one: a single number cannot be chased, cannot be dunned, and cannot answer "what is ninety days old". '
      + `Load the open invoices here INSTEAD, with the ${o.party} rows left blank in the Opening Balance column, and the balance is built from them.\n\n`
      + `A ${o.party} that already carries a migrated opening balance is refused, by name, rather than having invoices added on top of it — `
      + 'that would count the same money twice, in the sub-ledger and in the general ledger.\n\n'
      + 'Load only what is still OPEN. A paid invoice is history the old system keeps; what this needs is the unpaid remainder, so the ageing is right on day one.',
    fields: [
      { code: 'invoiceNumber', label: o.numberLabel, required: true,
        aliases: ['invoiceNo', 'documentNumber', 'reference'] },
      { code: 'partyNumber', label: o.party === 'debtor' ? 'Debtor Number' : 'Creditor Number', required: true,
        aliases: ['debtor', 'creditor', 'account', 'supplierNumber'],
        hint: 'Must already be loaded' },
      { code: 'invoiceDate', label: 'Invoice Date', kind: 'date', required: true,
        hint: 'The date the ageing is counted from' },
      { code: 'dueDate', label: 'Due Date', kind: 'date', hint: 'Blank uses the terms on the account' },
      { code: 'description', label: 'Description' },
      { code: 'total', label: 'Invoice Total', kind: 'money', required: true, hint: 'Including GST' },
      { code: 'gst', label: 'GST', kind: 'money', hint: 'Blank is zero' },
      { code: 'balance', label: 'Balance Outstanding', kind: 'money', required: true,
        hint: 'What is still unpaid. Never more than the total.' },
      { code: 'supplierRef', label: o.party === 'creditor' ? 'Supplier Reference' : 'Order Reference',
        hint: 'Their number for it, where you have one' },
    ],
    sample: o.party === 'debtor'
      ? ['INV-20481', 'DR000001', '14/08/2026', '13/09/2026', 'Hall hire, August', '1320.00', '120.00', '1320.00', 'PO-5512']
      : ['SI-99120', 'CR000044', '02/09/2026', '02/10/2026', 'Plant hire, September', '4620.00', '420.00', '4620.00', 'ACME-0912'],

    prepare: async () => ({ parties: new Map<string, { id: string; opening: number }>() }),

    validate: async (ctx: LoaderContext, row: MappedRow, prep: PrepareResult) => {
      const invoiceNumber = ctx.cell(row, 'invoiceNumber');
      if (!invoiceNumber) throw new BadRequestException(`${o.numberLabel} is required`);
      const partyNumber = ctx.cell(row, 'partyNumber');
      if (!partyNumber) throw new BadRequestException(`A ${o.party} number is required — an invoice has to belong to somebody`);

      const key = partyNumber.toLowerCase();
      let party = prep.parties.get(key) ?? null;
      if (!party) {
        const r = (await ctx.c.query(
          `SELECT p.id,
                  (SELECT count(*)::int FROM ${o.txnTable} t
                    WHERE t.${o.txnPartyColumn} = p.id AND t.narration = 'Opening balance (migration)') AS opening
             FROM ${o.partyTable} p
            WHERE lower(p.${o.partyNumberColumn})=$1 OR lower(p.legacy_ref)=$1 LIMIT 1`, [key])).rows[0];
        if (!r) throw new BadRequestException(`No ${o.party} carries the number "${partyNumber}" — load ${o.partyLabel} before the invoices`);
        party = { id: r.id as string, opening: Number(r.opening ?? 0) };
        prep.parties.set(key, party);
      }
      if (party.opening > 0) {
        throw new BadRequestException(
          `${partyNumber} was loaded with an opening balance, so loading invoices against it as well would count the same money twice. `
          + `Either clear the Opening Balance column for this ${o.party} and load ${o.partyLabel} again, or leave this invoice out.`);
      }

      const total = moneyCell(ctx, row, 'total', 'Invoice Total');
      const balance = moneyCell(ctx, row, 'balance', 'Balance Outstanding');
      if (total === null) throw new BadRequestException('Invoice Total is required');
      if (balance === null) throw new BadRequestException('Balance Outstanding is required — this file is the open items, so what is left is the point of it');
      if (Number(balance) > Number(total) + 0.004) {
        throw new BadRequestException(
          `Balance Outstanding (${balance}) is more than the Invoice Total (${total}). `
          + 'An invoice cannot owe more than it was for, and an ageing report built on one is wrong in a way nobody will spot.');
      }
      if (Number(balance) <= 0) {
        throw new BadRequestException(
          'Balance Outstanding is zero or less, so this invoice is settled. Load only what is still open: '
          + 'a paid invoice is history the old system keeps, and loading it here puts a line on an ageing report that nobody owes.');
      }
      const gst = moneyCell(ctx, row, 'gst', 'GST') ?? 0;

      return {
        line: row.line,
        naturalKey: invoiceNumber.toLowerCase(),
        data: {
          invoiceNumber, partyId: party.id,
          invoiceDate: dateCell(ctx, row, 'invoiceDate', 'Invoice Date'),
          dueDate: dateCell(ctx, row, 'dueDate', 'Due Date'),
          description: ctx.cell(row, 'description') || null,
          total, gst, balance,
          supplierRef: ctx.cell(row, 'supplierRef') || null,
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT u.key AS k, i.id FROM unnest($1::text[]) AS u(key)
           JOIN ${o.table} i ON lower(i.${o.numberColumn}) = u.key`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, _prep, existing) => {
      const out: ApplyOutcome[] = [];
      const touched = new Set<string>();
      for (const r of rows) {
        const d = r.data;
        touched.add(d.partyId);
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE ${o.table} SET invoice_date=COALESCE($2::date, invoice_date), due_date=COALESCE($3::date, due_date),
                    description=COALESCE($4, description), subtotal=$5, gst=$6, total=$7, balance=$8, updated_at=now()
              WHERE id=$1`,
            [id, d.invoiceDate, d.dueDate, d.description, Number(d.total) - Number(d.gst), d.gst, d.total, d.balance]);
          ctx.record(o.table, id, 'update');
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const newId = randomUUID();
        const cols = o.party === 'debtor'
          ? `(id, ${o.numberColumn}, debtor_id, invoice_date, due_date, description, subtotal, gst, total, balance, status, created_by)`
          : `(id, ${o.numberColumn}, supplier_ref, creditor_id, invoice_date, due_date, description, subtotal, gst, total, balance, status, created_by)`;
        const vals = o.party === 'debtor'
          ? [newId, d.invoiceNumber, d.partyId, d.invoiceDate, d.dueDate, d.description,
            Number(d.total) - Number(d.gst), d.gst, d.total, d.balance, 'issued', ctx.userId]
          : [newId, d.invoiceNumber, d.supplierRef, d.partyId, d.invoiceDate, d.dueDate, d.description,
            Number(d.total) - Number(d.gst), d.gst, d.total, d.balance, 'approved', ctx.userId];
        /* `due_date` is NOT NULL with a default of today, so a blank Due Date
           column has to fall through to the default rather than be sent as a
           null. The template says a blank uses the terms on the account, and
           this is what makes that true instead of a failed load. */
        const placeholders = vals.map((v, i) => {
          const col = cols.replace(/[()]/g, '').split(',').map((x) => x.trim())[i];
          return col === 'due_date' ? `COALESCE($${i + 1}::date, CURRENT_DATE)` : `$${i + 1}`;
        }).join(',');
        await ctx.c.query(`INSERT INTO ${o.table} ${cols} VALUES (${placeholders})`, vals);
        ctx.record(o.table, newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: r.naturalKey! });
      }

      /* THE PARTY'S BALANCE IS DERIVED, NEVER ADDED TO. Summing what this file
         carried would be wrong on the second run of a corrected file, and the
         sub-ledger total is what the ledger tie below is checked against. */
      if (touched.size) {
        await ctx.c.query(
          `UPDATE ${o.partyTable} p
              SET balance = COALESCE((SELECT sum(i.balance) FROM ${o.table} i
                                       WHERE i.${o.party === 'debtor' ? 'debtor_id' : 'creditor_id'} = p.id), 0)
            WHERE p.id = ANY($1::uuid[])`, [[...touched]]);
      }
      return out;
    },

    /* ---- AND IT TIES TO THE LEDGER, like every other opening balance -------
       Without this the sub-ledger would carry invoices the control account knew
       nothing about, which is the same silent inconsistency the debtor and
       creditor loads already guard against — and it is worse here, because the
       number looks right on the ageing report and wrong only in the accounts.
       `loaded` is what THIS BATCH inserted, read from the batch's own artifact
       ledger, so a resumed batch cannot post the opening journal twice (see
       tieToControl and migration 0263). Where an opening trial balance has
       already been posted, that is the authority and nothing is posted here at
       all; the variance is still reported. */
    finalize: async (ctx, stats) => {
      const loaded = round2(Number((await ctx.c.query(
        `SELECT COALESCE(SUM(t.balance),0)::numeric AS t
           FROM imports.import_artifact a JOIN ${o.table} t ON t.id = a.record_id
          WHERE a.batch_id=$1 AND a.table_name=$2 AND a.action='insert'`,
        [ctx.batchId, o.table])).rows[0]?.t ?? 0));
      return tieToControl(ctx, finance, {
        control: o.control, loaded, side: o.side,
        narration: `Opening ${o.what} (migration batch ${ctx.batchId.slice(0, 8)})`,
        lineNarration: `Opening ${o.what}`,
        subledgerSql: `SELECT COALESCE(SUM(balance),0) AS bal FROM ${o.table} WHERE balance > 0`,
        what: o.what, control_name: o.what,
        note: `${stats.inserted} open invoice(s) added, ${stats.updated} matched and updated.`,
      });
    },

    report: async (ctx) => {
      const r = (await ctx.c.query(
        `SELECT count(*)::int AS n, COALESCE(sum(balance),0) AS owed,
                count(*) FILTER (WHERE due_date < CURRENT_DATE)::int AS overdue
           FROM ${o.table} WHERE balance > 0`)).rows[0];
      return {
        checks: [{
          key: `${o.key}.aged`, label: 'Open items, and how many are already overdue',
          state: 'ok',
          detail: `${r.n} open invoice(s) totalling $${Number(r.owed).toFixed(2)}, of which ${r.overdue} ${Number(r.overdue) === 1 ? 'is' : 'are'} already past their due date. `
            + 'That is the ageing the first report after go-live will show.',
        }],
      };
    },
  };
}

function arInvoices(finance: FinanceService): LoaderDefinition {
  return invoiceLoader(finance, {
    key: 'ar_invoices', module: 'finance', label: 'Open Sundry Debtor Invoices', order: 3.1, dependsOn: ['debtors'],
    table: 'property.ar_invoice', party: 'debtor',
    partyTable: 'property.ar_debtor', partyNumberColumn: 'debtor_number', partyLabel: 'Sundry Debtors',
    numberColumn: 'invoice_number', numberLabel: 'Invoice Number', control: SUNDRY_DEBTORS,
    txnTable: 'property.ar_transaction', txnPartyColumn: 'debtor_id',
    side: 'debit', what: 'sundry debtors',
  });
}

function apInvoices(finance: FinanceService): LoaderDefinition {
  return invoiceLoader(finance, {
    key: 'ap_invoices', module: 'finance', label: 'Open Creditor Invoices', order: 4.1, dependsOn: ['creditors'],
    table: 'property.ap_invoice', party: 'creditor',
    partyTable: 'property.ap_creditor', partyNumberColumn: 'creditor_number', partyLabel: 'Creditors',
    numberColumn: 'bill_number', numberLabel: 'Bill Number', control: CREDITORS,
    txnTable: 'property.ap_transaction', txnPartyColumn: 'creditor_id',
    side: 'credit', what: 'creditors',
  });
}
