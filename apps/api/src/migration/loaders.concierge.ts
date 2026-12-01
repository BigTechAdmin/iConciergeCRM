/* =============================================================================
 * loaders.concierge.ts — THE COUNTER'S OWN SETUP: who takes appointments, and
 * the letters a council sends.
 *
 * ---- WHY THIS FILE EXISTS ---------------------------------------------------
 *
 * Both of these were on the "set up on the screen" list, each with a reason
 * written beside it, and on reading those reasons again neither held up.
 *
 * APPOINTMENT HOSTS. The reason said a host's availability is "a decision about
 * how the counter runs rather than rows anybody holds in a file". Both halves of
 * that are true and the conclusion does not follow: a decision about how the
 * counter runs is exactly the kind of thing a council HAS written down, usually
 * as the roster, and a council with thirty hosts was being asked to key thirty
 * weekly patterns into a screen one at a time. The thing that is genuinely not
 * loaded here is the APPOINTMENTS — a booking is a commitment to a resident on a
 * date, the old system keeps making them until the day it is switched off, and
 * loading a week of them produces a diary that is wrong by the weekend. That
 * argument is about the bookings, and it was being used to justify not loading
 * the hosts.
 *
 * LETTER TEMPLATES. The reason said a loader "would move the words and not the
 * approval, which is the part that matters, and would leave a council sending
 * letters nobody had read". That is a real risk and the answer to it is not to
 * make somebody retype forty letters: it is to load every template NOT IN USE,
 * so the words move and the approval does not. A template loaded here cannot be
 * sent until somebody opens it, reads it and switches it on, which is the same
 * gate the reason was asking for and is now enforced rather than achieved by
 * making the import impossible.
 *
 *   7.80  Appointment Hosts     property.appointment_host
 *   7.81  Letter Templates      property.document_template
 *
 * ---- WHAT IS DELIBERATELY NOT HERE -----------------------------------------
 *
 * The RESIDENT NOTICE templates (platform.message_template) are not loadable and
 * should not be. Each one is keyed to an EVENT THIS PRODUCT RAISES — a request
 * acknowledged, a permit issued, an inspection booked — so the list is the
 * product's rather than the council's, it ships complete, and its body is a
 * block structure rather than a paragraph. A council changes the wording of the
 * ones it uses; there is nothing to import, because there is no other system
 * whose notices are keyed to these events. The letterhead is one upload.
 *
 * ---- THE MARKUP, AND WHY IT IS NOT SANITISED -------------------------------
 *
 * A letter body may be HTML, and this is the second loader in the product that
 * moves markup. The knowledge-base loader runs its bodies through the
 * product's sanitiser; this one must not, and the difference is deliberate.
 * That sanitiser drops `style`, and a printed letter is the one place in this
 * product where a council's own inline styling is honoured on purpose: the print
 * route declares its theme as a DEFAULT so that anything the template declares
 * inline still wins. Sanitising here would quietly restyle a council's
 * letterhead to look like somebody else's.
 *
 * So the control is narrow and stated instead: a body carrying a script, a
 * stylesheet or an inline event handler is REFUSED with the line number, because
 * none of those three is ever part of a letter, and everything else a council
 * wrote is loaded as they wrote it.
 * ===========================================================================*/
import { BadRequestException } from '@nestjs/common';
import type { ApplyOutcome, LoaderDefinition } from './loader.types';
import { lookupIndex } from './loaders';

const intOr = (raw: string, dflt: number): number => {
  const n = Number(String(raw ?? '').trim());
  return Number.isFinite(n) ? Math.round(n) : dflt;
};

const yesNo = (raw: string, dflt: boolean): boolean => {
  const v = String(raw ?? '').trim().toLowerCase();
  if (!v) return dflt;
  return ['y', 'yes', 'true', '1', 't'].includes(v);
};

/* ---- THE WEEKDAYS, IN EVERY SPELLING A ROSTER USES ------------------------
 * The column stores ISO weekday numbers as a comma-separated list, which is
 * what the staff screen's tick-boxes read. A council's roster says "Mon-Fri",
 * "Monday, Wednesday" or "M,W,F", and a loader that only accepted "1,2,3,4,5"
 * would be a loader every council had to pre-process a file for. */
const DAY_WORDS: Record<string, number> = {
  mon: 1, monday: 1, m: 1, '1': 1,
  tue: 2, tues: 2, tuesday: 2, t: 2, '2': 2,
  wed: 3, weds: 3, wednesday: 3, w: 3, '3': 3,
  thu: 4, thur: 4, thurs: 4, thursday: 4, th: 4, '4': 4,
  fri: 5, friday: 5, f: 5, '5': 5,
  sat: 6, saturday: 6, sa: 6, '6': 6,
  sun: 7, sunday: 7, su: 7, '7': 7,
};
const DAY_NAME = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/** "Mon-Fri", "Monday, Wednesday", "1,3,5" or "Tue to Thu" as ISO numbers. */
function parseDays(raw: string): number[] {
  const text = String(raw ?? '').trim();
  if (!text) return [];
  const out = new Set<number>();
  for (const part of text.split(/[,;/|]+/)) {
    const bit = part.trim().toLowerCase();
    if (!bit) continue;
    /* A RANGE, because "Mon-Fri" is how every roster in the country writes it
       and expanding it here is the difference between a file that loads and a
       file an officer has to rewrite. */
    const range = bit.match(/^([a-z0-9]+)\s*(?:-|–|to|through)\s*([a-z0-9]+)$/);
    if (range) {
      const a = DAY_WORDS[range[1]];
      const b = DAY_WORDS[range[2]];
      if (!a || !b) throw new BadRequestException(`"${part.trim()}" is not a range of weekdays. Write it as Mon-Fri, or list the days.`);
      if (a <= b) for (let d = a; d <= b; d++) out.add(d);
      /* A WRAPPING RANGE IS REFUSED rather than guessed. "Fri-Mon" could mean
         three days or five and a council that meant one of them should not find
         out which this loader assumed. */
      else throw new BadRequestException(`"${part.trim()}" runs backwards through the week. List the days instead, so there is no doubt which ones you mean.`);
      continue;
    }
    const d = DAY_WORDS[bit];
    if (!d) throw new BadRequestException(`"${part.trim()}" is not a day of the week.`);
    out.add(d);
  }
  return [...out].sort((x, y) => x - y);
}

/** "9", "9am", "09:00", "9:30 am", "1400" as HH:MM. */
function parseTime(raw: string, label: string): string | null {
  const text = String(raw ?? '').trim().toLowerCase().replace(/\s+/g, '');
  if (!text) return null;
  const m = text.match(/^(\d{1,2})(?::?(\d{2}))?(am|pm)?$/);
  if (!m) throw new BadRequestException(`${label} is not a time. Write it as 9:00, 09:00, 9am or 1400.`);
  let h = Number(m[1]);
  const min = m[2] ? Number(m[2]) : 0;
  /* "1400" with no separator and no am/pm is 24-hour, which is how a roster
     exported from a rostering system usually writes it. */
  if (!m[2] && !m[3] && m[1].length === 4) {
    h = Number(m[1].slice(0, 2));
    const mm = Number(m[1].slice(2));
    if (h > 23 || mm > 59) throw new BadRequestException(`${label} is not a time of day.`);
    return `${String(h).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
  }
  if (m[3] === 'pm' && h < 12) h += 12;
  if (m[3] === 'am' && h === 12) h = 0;
  if (h > 23 || min > 59) throw new BadRequestException(`${label} is not a time of day.`);
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

/* =========================================================================
 *  7.80  WHO TAKES APPOINTMENTS, AND WHEN
 * ====================================================================== */
export function appointmentHosts(): LoaderDefinition {
  return {
    key: 'appointment_hosts', module: 'appointments', label: 'Appointment Hosts', order: 7.80,
    naturalKey: {
      field: 'name', label: 'Host Name',
      describe: 'A host is identified by the name a resident sees when they choose who to meet, because that is the only thing the register holds that is unique to one. Re-loading the same file updates each host\'s availability rather than creating a second entry with the same name.',
    },
    guidance: 'Who at the council can be booked, and when. The hours here are what the resident app OFFERS and what the API accepts, so a host whose days or hours are wrong is a host residents will ask to see at a time nobody is there. Days can be written the way your roster writes them: "Mon-Fri", "Monday, Wednesday", "1,3,5". Times can be "9am", "09:00" or "1400". The APPOINTMENTS THEMSELVES ARE NOT LOADED and that is deliberate: a booking is a commitment to a resident on a date, your old system keeps making them until the day it is switched off, and a week of loaded bookings is wrong by the weekend. Let the old diary empty and start this one.',
    fields: [
      { code: 'name', label: 'Host Name', required: true, aliases: ['host', 'officer'],
        hint: 'What the resident sees. "Rates Team", "Duty Planner" and a person\'s name are all fine.' },
      { code: 'title', label: 'What They Are Called', aliases: ['role', 'position'],
        hint: 'Shown under the name. "Senior Development Planner".' },
      { code: 'days', label: 'Days Available', aliases: ['availableDays', 'weekdays'],
        hint: 'Mon-Fri, or "Monday, Wednesday", or 1,3,5. Blank is Monday to Friday.' },
      { code: 'fromTime', label: 'From', aliases: ['availableFrom', 'start'], hint: '9am, 09:00 or 0900. Blank is 09:00.' },
      { code: 'toTime', label: 'To', aliases: ['availableTo', 'end'], hint: '5pm, 17:00 or 1700. Blank is 17:00.' },
      { code: 'slotMinutes', label: 'Appointment Length In Minutes', kind: 'number', aliases: ['slot', 'duration'],
        hint: 'How long one appointment takes. Blank is 30.' },
      { code: 'minNoticeHours', label: 'Notice Required In Hours', kind: 'number', aliases: ['notice'],
        hint: 'How far ahead a resident must ask. 0 means later today is fine. Blank is 24.' },
      { code: 'sortOrder', label: 'Sort Order', kind: 'number', hint: 'The order residents see them in. Blank is 100.' },
      { code: 'isActive', label: 'Can Be Booked', kind: 'boolean', hint: 'Blank is yes' },
    ],
    sample: ['Duty Planner', 'Development Assessment', 'Mon-Fri', '9:30am', '4pm', '30', '24', '20', 'Y'],

    async validate(ctx, row) {
      const name = ctx.cell(row, 'name');
      if (!name) {
        throw new BadRequestException('Host Name is required. It is what the resident sees when they choose who to meet.');
      }
      const days = parseDays(ctx.cell(row, 'days'));
      const from = parseTime(ctx.cell(row, 'fromTime'), 'From');
      const to = parseTime(ctx.cell(row, 'toTime'), 'To');
      const slot = intOr(ctx.cell(row, 'slotMinutes'), 30);
      const notice = intOr(ctx.cell(row, 'minNoticeHours'), 24);

      /* ---- THE FOUR REFUSALS, each of which produces a host nobody can book
         and none of which the database would have caught. A council that loaded
         one of these would find out from a resident who could not get an
         appointment, which is the slowest possible way to find out. */
      if (ctx.cell(row, 'days') && !days.length) {
        throw new BadRequestException('Days Available names no day of the week, so this host could never be booked. Leave the column blank for Monday to Friday.');
      }
      const f = from || '09:00';
      const t = to || '17:00';
      if (t <= f) {
        throw new BadRequestException(`This host is available from ${f} to ${t}, which is no time at all. Check the two columns are the right way round.`);
      }
      if (slot < 5 || slot > 480) {
        throw new BadRequestException('An appointment is between 5 minutes and 8 hours long.');
      }
      const minutes = (Number(t.slice(0, 2)) * 60 + Number(t.slice(3))) - (Number(f.slice(0, 2)) * 60 + Number(f.slice(3)));
      if (slot > minutes) {
        throw new BadRequestException(
          `An appointment of ${slot} minutes does not fit between ${f} and ${t}, so this host would offer no times at all.`);
      }
      if (notice < 0 || notice > 2160) {
        throw new BadRequestException('Notice Required is between 0 hours and 90 days.');
      }
      return {
        line: row.line,
        naturalKey: name.trim().toLowerCase(),
        data: {
          name: name.trim(),
          title: ctx.cell(row, 'title') || null,
          days: (days.length ? days : [1, 2, 3, 4, 5]).join(','),
          from: f, to: t, slot, notice,
          sortOrder: intOr(ctx.cell(row, 'sortOrder'), 100),
          isActive: yesNo(ctx.cell(row, 'isActive'), true),
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT id, lower(btrim(name)) AS k FROM property.appointment_host
          WHERE lower(btrim(name)) = ANY($1::text[])`, [keys]);
      return new Map(r.rows.map((x: any) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.appointment_host
                SET name=$2, title=$3, available_days=$4, available_from=$5::time, available_to=$6::time,
                    slot_minutes=$7, min_notice_hours=$8, sort_order=$9, is_active=$10, updated_at=now()
              WHERE id=$1`,
            [id, d.name, d.title, d.days, d.from, d.to, d.slot, d.notice, d.sortOrder, d.isActive]);
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const ins = await ctx.c.query(
          `INSERT INTO property.appointment_host
             (name, title, available_days, available_from, available_to,
              slot_minutes, min_notice_hours, sort_order, is_active)
           VALUES ($1,$2,$3,$4::time,$5::time,$6,$7,$8,$9) RETURNING id`,
          [d.name, d.title, d.days, d.from, d.to, d.slot, d.notice, d.sortOrder, d.isActive]);
        ctx.record('property.appointment_host', ins.rows[0].id, 'insert');
        existing.set(r.naturalKey!, ins.rows[0].id);
        out.push({ line: r.line, action: 'insert', id: ins.rows[0].id });
      }
      return out;
    },

    report: async (ctx) => {
      const r = (await ctx.c.query(
        `SELECT count(*)::int AS hosts,
                count(*) FILTER (WHERE is_active)::int AS bookable
           FROM property.appointment_host`)).rows[0];
      /* A HOST WHO CAN BE BOOKED ON NO DAY. The column is free text in the
         database, so a row carrying an empty list or a list of nothing survives
         every constraint and produces a host the app offers and no time under
         it. Reported rather than refused, because a council may have switched a
         host off while they work out the roster. */
      const noDays = (await ctx.c.query(
        `SELECT name FROM property.appointment_host
          WHERE is_active
            AND COALESCE(btrim(available_days), '') = ''
          ORDER BY name LIMIT 5`)).rows.map((x: any) => x.name);
      /* WEEKEND HOSTS, counted and reported rather than questioned: it is a
         real choice at a council with a Saturday counter and it is also the
         commonest sign that a roster column was read in the wrong order. */
      const weekend = (await ctx.c.query(
        `SELECT count(*)::int AS n FROM property.appointment_host
          WHERE is_active AND (available_days LIKE '%6%' OR available_days LIKE '%7%')`)).rows[0].n;
      return {
        checks: [
          {
            key: 'appointment_hosts', label: 'People and teams residents can book',
            state: 'ok', count: r.hosts,
            detail: `${r.hosts} host(s), ${r.bookable} of them bookable`
              + `${weekend ? `, ${weekend} available at the weekend` : ''}`
              + '. The appointments themselves are deliberately not loaded: a booking is a commitment to a resident on a date, and the old diary keeps filling until the day it is switched off.',
          },
          {
            key: 'appointment_hosts_days', label: 'Bookable hosts available on no day',
            state: noDays.length ? 'warn' : 'ok',
            count: noDays.length,
            detail: noDays.length
              ? `${noDays.length === 1 ? 'One host is' : `${noDays.length} hosts are`} bookable but available on no day of the week, so the app will offer them and then offer no times. Set their days, or switch them off until the roster is settled.`
              : 'Every bookable host is available on at least one day.',
            examples: noDays,
          },
        ],
      };
    },
  };
}

/* =========================================================================
 *  7.81  THE LETTERS A COUNCIL SENDS
 * ====================================================================== */
export function letterTemplates(): LoaderDefinition {
  return {
    key: 'letter_templates', module: 'messaging', label: 'Letter Templates', order: 7.81,
    chunkSize: 100,
    naturalKey: {
      field: 'name', label: 'Template Name',
      describe: 'A template is identified by its name, because that is what an officer picks from the list when they write a letter. Re-loading the same file updates each template\'s wording rather than leaving two with the same name for an officer to choose between.',
    },
    guidance: 'The letters your council already sends, so nobody has to retype forty of them. EVERY TEMPLATE LOADS SWITCHED OFF and that is the point of doing it this way: the words come across, the approval does not. A template cannot be used until somebody opens it, re-reads it against this product\'s own merge fields and switches it on, which is the step that stops a council sending a letter nobody has read. Bodies may be HTML and your own inline styling is kept exactly as written, because a letter is printed on your paper; a body carrying a script, a stylesheet or an onclick is refused, since none of those is ever part of a letter.',
    fields: [
      { code: 'name', label: 'Template Name', required: true,
        hint: 'What an officer picks from the list. "Rates reminder - first notice".' },
      { code: 'category', label: 'Category', hint: 'How the list is grouped. "Rates", "Planning", "Animals".' },
      { code: 'body', label: 'The Letter', required: true, aliases: ['text', 'content'],
        hint: 'Plain text or HTML. Kept as written, including your own styling.' },
      { code: 'correspondenceKind', label: 'What This Product Generates It For', kind: 'lookup',
        aliases: ['kind'],
        hint: 'Leave blank for a letter an officer writes. Set it only to replace the wording this product uses for one of its own automatic documents.',
        accepts: async () => lookupIndex(
          [
            { id: 'da_notification', code: 'da_notification', label: 'Development application: notifying neighbours' },
            { id: 'da_determination', code: 'da_determination', label: 'Development application: the determination' },
            { id: 'da_info_request', code: 'da_info_request', label: 'Development application: asking for more information' },
            { id: 'da_referral', code: 'da_referral', label: 'Development application: referring it on' },
            { id: 'da_breach_notice', code: 'da_breach_notice', label: 'Planning: a notice served about a breach' },
          ],
          'the documents this product generates'),
      },
    ],
    sample: ['Rates reminder - first notice', 'Rates', '<p>Dear {{name}},</p><p>Our records show rates of {{amount}} are outstanding on {{address}}.</p>', ''],

    async validate(ctx, row) {
      const name = ctx.cell(row, 'name');
      if (!name) throw new BadRequestException('Template Name is required. It is what an officer picks from the list.');
      const body = ctx.cell(row, 'body');
      if (!body || !body.trim()) {
        throw new BadRequestException('The Letter is empty. A template with no words is a letter an officer would send blank, so load it with its wording or leave the row out.');
      }
      /* ---- THE THREE CONSTRUCTS THAT ARE NEVER PART OF A LETTER ----------
         Refused by name rather than stripped, because stripping is silent and
         this is a council asking a question about a file it brought: a body
         carrying a script tag is a body from a web page rather than a letter,
         and the honest answer is to say so with the line number. */
      if (/<\s*script\b/i.test(body)) {
        throw new BadRequestException('The Letter contains a <script> tag. That is a web page rather than a letter, and this product will not store one in a document it prints.');
      }
      if (/<\s*style\b/i.test(body)) {
        throw new BadRequestException('The Letter contains a <style> block. Put styling on the elements themselves, which is kept exactly as written, rather than in a stylesheet.');
      }
      const handler = body.match(/\son[a-z]+\s*=/i);
      if (handler) {
        throw new BadRequestException(`The Letter contains "${handler[0].trim()}", which runs code when somebody opens the document. Remove it; the rest of your markup is kept.`);
      }
      const kind = ctx.cell(row, 'correspondenceKind');
      return {
        line: row.line,
        naturalKey: name.trim().toLowerCase(),
        data: {
          name: name.trim(),
          category: ctx.cell(row, 'category') || null,
          body,
          correspondenceKind: kind ? kind.trim() : null,
        },
      };
    },

    /* ---- THE GATE: TWO TEMPLATES CLAIMING ONE OF THIS PRODUCT'S DOCUMENTS
     * The correspondence kind is what decides which wording this product uses
     * when it generates a determination or a notice. Two templates claiming the
     * same kind is not a duplicate row, it is two answers to "which letter does
     * this council send", and the service would take whichever the query
     * returned first. Caught over the whole file, because the two rows can be
     * two hundred lines apart. */
    gate: async (ctx, rows) => {
      /* The gate sees the file as it was MAPPED, not as it was validated, so
         the cells are read here the same way validate() reads them. */
      const seen = new Map<string, { line: number; name: string }>();
      for (const r of rows) {
        const kind = String(ctx.cell(r, 'correspondenceKind') || '').trim();
        if (!kind) continue;
        const name = String(ctx.cell(r, 'name') || '').trim();
        const first = seen.get(kind);
        if (first) {
          throw new BadRequestException(
            `Lines ${first.line} and ${r.line} both set "${kind}" as what this product generates them for, and only one template can be the council's wording for it. Leave the column blank on whichever of the two is an officer's own letter.`);
        }
        seen.set(kind, { line: r.line, name });
      }
      /* ONE ALREADY IN THE DATABASE IS NOT REFUSED, and that is the schema's
         own design rather than a looser rule. The unique index is over the
         ACTIVE rows only, because a RETIRED wording keeps its kind: somebody
         will one day be asked to produce the letter that was actually sent, and
         the wording it was generated from has to survive.
         A loaded template arrives switched off, so it is a retired wording the
         moment it lands. Refusing it would block the commonest reason a council
         loads one of these at all: replacing the determination wording with
         their own. The swap happens when they switch it on, which retires the
         other one and says which (documents.service.updateTemplate), and the
         report below is what tells them it is waiting to be swapped. */
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT id, lower(btrim(name)) AS k FROM property.document_template
          WHERE lower(btrim(name)) = ANY($1::text[])`, [keys]);
      return new Map(r.rows.map((x: any) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          /* IS_ACTIVE IS NOT TOUCHED ON AN UPDATE. A council that has already
             read a template and switched it on, and then re-loads a corrected
             file, must not have it switched off again under them: the approval
             they gave was to this template, and a changed body is a reason to
             tell them rather than to revoke it. The report below is what tells
             them, by counting what is still off. */
          await ctx.c.query(
            `UPDATE property.document_template
                SET name=$2, category=$3, body=$4, correspondence_kind=$5, updated_at=now()
              WHERE id=$1`,
            [id, d.name, d.category, d.body, d.correspondenceKind]);
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        /* SWITCHED OFF, EVERY TIME. This is the whole safety argument for
           loading letters at all: the words move and the approval does not. */
        const ins = await ctx.c.query(
          `INSERT INTO property.document_template (name, category, body, correspondence_kind, is_active)
           VALUES ($1,$2,$3,$4,false) RETURNING id`,
          [d.name, d.category, d.body, d.correspondenceKind]);
        ctx.record('property.document_template', ins.rows[0].id, 'insert');
        existing.set(r.naturalKey!, ins.rows[0].id);
        out.push({ line: r.line, action: 'insert', id: ins.rows[0].id });
      }
      return out;
    },

    report: async (ctx) => {
      const r = (await ctx.c.query(
        `SELECT count(*)::int AS total,
                count(*) FILTER (WHERE NOT is_active)::int AS waiting,
                count(*) FILTER (WHERE correspondence_kind IS NOT NULL)::int AS wired
           FROM property.document_template`)).rows[0];
      /* A TEMPLATE WITH NO MERGE FIELD AT ALL. Not an error: a standing letter
         that says the same thing to everybody is a real template. It is also
         what a body looks like when the old system's merge syntax did not
         survive the export, which is the single most likely thing to go wrong
         here and the thing an officer re-reading forty letters would want
         pointing at first. */
      const noMerge = (await ctx.c.query(
        `SELECT name FROM property.document_template
          WHERE body NOT LIKE '%{{%' AND body NOT LIKE '%[%]%'
          ORDER BY name LIMIT 5`)).rows.map((x: any) => x.name);
      /* A LOADED WORDING WAITING TO REPLACE ONE IN USE. The index allows both
         to exist because only one may be ACTIVE, so this is the correct state
         and not an error; it is also the state in which the council is still
         sending the old letter, which is the thing they would want told. */
      const replacing = (await ctx.c.query(
        `SELECT t.name FROM property.document_template t
          WHERE t.correspondence_kind IS NOT NULL AND NOT t.is_active
            AND EXISTS (SELECT 1 FROM property.document_template o
                         WHERE o.correspondence_kind = t.correspondence_kind AND o.is_active)
          ORDER BY t.name LIMIT 5`)).rows.map((x: any) => x.name);
      return {
        checks: [
          {
            key: 'letter_templates', label: 'Letters the council sends',
            state: 'ok', count: r.total,
            detail: `${r.total} template(s)`
              + `${r.wired ? `, ${r.wired} of them the council's own wording for a document this product generates` : ''}`
              + '. Resident notice templates are not loaded: each one is keyed to an event this product raises rather than to anything your old system had, so they ship complete and you change the wording of the ones you use.',
          },
          {
            key: 'letter_templates_approval', label: 'Templates waiting to be read and switched on',
            /* WARN, NOT OK, and deliberately so even though it is the correct
               state immediately after a load. It is the one thing left to do
               and the one thing a council will otherwise discover when an
               officer cannot find a letter in the list. */
            state: r.waiting ? 'warn' : 'ok',
            count: r.waiting,
            detail: r.waiting
              ? `${r.waiting} template(s) are loaded but switched off, which is how every loaded template arrives. Open each one, check its merge fields against this product's, and switch it on. Until then an officer cannot pick it, which is the point: the words were imported and the approval was not.`
              : 'Every template has been read and switched on.',
          },
          {
            key: 'letter_templates_replacing', label: 'Loaded wordings waiting to replace one in use',
            state: replacing.length ? 'warn' : 'ok',
            count: replacing.length,
            detail: replacing.length
              ? `${replacing.length} loaded template(s) are the council's own wording for a letter this product generates, and another wording is in use for each. Switching one of these on retires the other, which is kept so that the letters already sent from it can still be produced. Until you do, this product keeps sending the wording that is in use.`
              : 'No loaded wording is waiting to replace one in use.',
            examples: replacing,
          },
          {
            key: 'letter_templates_merge', label: 'Templates with no merge field in them',
            state: 'ok',
            count: noMerge.length,
            detail: noMerge.length
              ? `${noMerge.length} template(s) contain no merge field. That is correct for a standing letter that says the same thing to everybody, and it is also what a body looks like when the old system's merge syntax did not survive the export. Worth reading these first.`
              : 'Every template carries at least one merge field.',
            examples: noMerge,
          },
        ],
      };
    },
  };
}

export function conciergeLoaders(): LoaderDefinition[] {
  return [appointmentHosts(), letterTemplates()];
}
