/* =============================================================================
 * Low-code QUERY engine — turns a structured, allow-listed query definition into
 * PARAMETERISED SQL. Customers never write SQL.
 *
 *   • SOURCES are either CURATED (hand-written FROM + joins for friendly labels)
 *     or AUTO-DISCOVERED from the database schema so every business table appears
 *     in the builder automatically — minus a safety denylist (no credential /
 *     session / secret tables, no bytea/json/secret columns).
 *   • COLUMNS are fixed SQL expressions referenced by key — never raw input.
 *   • OPERATORS are allow-listed. Filter VALUES are always bound parameters.
 *   • Some filters are "runtime params": the person viewing the list types the
 *     value (search), bound safely at run time.
 * Tenant isolation is structural (one DB per council).
 * ===========================================================================*/
import { HARDSHIP_CIRCUMSTANCES } from '../rates/hardship-access';
import { EFFECTIVE_MARKING, MARKING_JOINS } from '../communications/body-marking';
import { BODY_MARKINGS, readableBodyMarkings } from '../notifications/message-sensitivity';
import { DC_CURATED } from '../contributions/dc-lists';

export type Runner = (sql: string, params?: any[]) => Promise<any[]>;
export interface Col { key: string; label: string; expr: string; type?: string; hidden?: boolean }
export interface Resolved {
  code: string; label: string; from: string; columns: Record<string, Col>;
  /**
   * Bound values the SOURCE's own expressions reference, by TOKEN rather than by
   * number — `sourceParam(0)` writes the token and buildSql turns it into a real
   * `$n` at the end, once it knows how many filter values came first.
   *
   * A TOKEN AND NOT A NUMBER, and that is the second attempt. The first gave the
   * source $1 and pushed its values in ahead of the filters, which is correct
   * whenever the statement mentions them — and a list over a guarded table that
   * never names the guarded column does NOT mention them, so every such list
   * failed at bind time ("bind message supplies 1 parameters, but prepared
   * statement requires 0"). That is most correspondence reports: subject, channel,
   * date and delivery outcome, no wording. A token is allocated only where it is
   * actually emitted, so a source can carry a parameter for a column nobody
   * selected and cost nothing.
   *
   * Empty for every source that has no guard; see BODY_GUARDED.
   */
  params?: any[];
  /**
   * FROM text the source's PARAMETERISED expressions need, and nothing else does.
   *
   * Kept out of `from` so buildSql can append it only when one of those
   * expressions was actually emitted: a correspondence report that lists the
   * subject, the channel and the delivery outcome and never asks for the wording
   * should cost exactly what it cost before this guard existed, and on 200,000
   * rows the two LEFT JOINs are the whole of the cost. The invariant this rests on
   * is that the aliases these joins introduce are named ONLY inside expressions
   * carrying a source token — see BODY_GUARDED.
   */
  guardJoins?: string;
  /** Tables joined in for "related data" (11 November), so the caller's own
   *  permission on each can be checked: `table:<name>` codes. */
  joinTables?: string[];
}

// --- Curated sources (nice joins/labels for the common ones) -----------------
const CURATED: Record<string, Resolved> = {
  service_requests: {
    code: 'service_requests', label: 'Service Requests',
    from: `property.service_request sr
           LEFT JOIN property.sr_request_type t ON t.id = sr.type_id
           LEFT JOIN property.sr_status s       ON s.id = sr.status_id
           LEFT JOIN property.sr_category cat   ON cat.id = sr.category_id
           LEFT JOIN property.customer cu       ON cu.id = sr.customer_id
           LEFT JOIN property.property p        ON p.id = sr.property_id`,
    columns: {
      reference: { key: 'reference', label: 'Reference', expr: 'sr.reference_number' },
      type: { key: 'type', label: 'Type', expr: 't.name' },
      category: { key: 'category', label: 'Category', expr: 'cat.name' },
      status: { key: 'status', label: 'Status', expr: 's.name' },
      priority: { key: 'priority', label: 'Priority', expr: 'sr.priority' },
      customer: { key: 'customer', label: 'Customer', expr: 'cu.full_name' },
      property: { key: 'property', label: 'Property', expr: 'p.formatted_address' },
      received: { key: 'received', label: 'Received', expr: 'sr.received_date', type: 'datetime' },
      due: { key: 'due', label: 'Due', expr: 'sr.due_date', type: 'datetime' },
      finalised: { key: 'finalised', label: 'Finalised', expr: 'sr.finalised_date', type: 'datetime' },
    },
  },
  customers: {
    code: 'customers', label: 'Customers',
    from: `property.customer cu`,
    columns: {
      number: { key: 'number', label: 'Customer #', expr: 'cu.customer_number' },
      name: { key: 'name', label: 'Name', expr: 'cu.full_name' },
      email: { key: 'email', label: 'Email', expr: 'cu.email::text' },
      mobile: { key: 'mobile', label: 'Mobile', expr: 'cu.mobile' },
      kind: { key: 'kind', label: 'Type', expr: 'cu.kind' },
      created: { key: 'created', label: 'Created', expr: 'cu.created_at', type: 'datetime' },
    },
  },

  /* =========================================================================
   * THE THREE GOVERNANCE SOURCES, AND WHY THEY ARE VIEWS RATHER THAN TABLES.
   *
   * A council has to be able to report on its own meetings: how many items an
   * ordinary meeting carries, how many decisions were taken this quarter, which
   * items came late. That is ordinary business reporting and the low-code
   * builder is where a council does it without asking for a code change.
   *
   * It cannot be done over property.agenda_item, property.gov_resolution or
   * property.gov_minute_item, because each of those holds PUBLIC and
   * CONFIDENTIAL business in the same table, row by row, and the permission this
   * layer can express is per SOURCE. Requiring governance.confidential for the
   * base tables (see dataPermissionForSource) is the only safe table-level
   * answer, and on its own it would take meeting reporting away from the
   * governance team, who by design do NOT hold that permission.
   *
   * So the low-code layer is pointed at the three views migration 0205 exists
   * for. They are THE public boundary of this module: every unauthenticated
   * endpoint already reads through them, they re-derive confidentiality from the
   * item AND the report AND the resolution rather than trusting one flag, and
   * they only ever show a meeting whose agenda or minutes are published. A list
   * built on them cannot carry a closed-session row however it is filtered,
   * sorted or exported, which is a property of the SOURCE and not of the person
   * who built the query.
   *
   * They are CURATED rather than discovered because catalogue() discovers BASE
   * TABLEs only, and because a curated source can carry the meeting join and the
   * friendly labels a report needs. Reporting on meetings through these is
   * better than it was over the base tables, not worse.
   * ======================================================================= */
  public_agenda: {
    code: 'public_agenda', label: 'Meeting Agendas (public items)',
    from: `property.v_public_agenda_item v`,
    columns: {
      meeting: { key: 'meeting', label: 'Meeting', expr: 'v.meeting_reference' },
      meetingTitle: { key: 'meetingTitle', label: 'Meeting Title', expr: 'v.meeting_title' },
      meetingDate: { key: 'meetingDate', label: 'Meeting Date', expr: 'v.meeting_date', type: 'date' },
      section: { key: 'section', label: 'Order of Business', expr: 'v.section_code' },
      itemNo: { key: 'itemNo', label: 'Item No', expr: 'v.item_no', type: 'number' },
      title: { key: 'title', label: 'Item', expr: 'v.title' },
      summary: { key: 'summary', label: 'Summary', expr: 'v.summary' },
      status: { key: 'status', label: 'Status', expr: 'v.status' },
      lateItem: { key: 'lateItem', label: 'Late Item', expr: 'v.is_late_item', type: 'boolean' },
      agendaPublished: { key: 'agendaPublished', label: 'Agenda Published', expr: 'v.agenda_published_at', type: 'datetime' },
    },
  },
  public_decisions: {
    code: 'public_decisions', label: 'Council Decisions (public register)',
    from: `property.v_public_resolution v`,
    columns: {
      meeting: { key: 'meeting', label: 'Meeting', expr: 'v.meeting_reference' },
      meetingType: { key: 'meetingType', label: 'Meeting Type', expr: 'v.meeting_type' },
      meetingDate: { key: 'meetingDate', label: 'Meeting Date', expr: 'v.meeting_date', type: 'date' },
      itemNo: { key: 'itemNo', label: 'Item No', expr: 'v.item_no', type: 'number' },
      itemTitle: { key: 'itemTitle', label: 'Item', expr: 'v.item_title' },
      resolutionNo: { key: 'resolutionNo', label: 'Resolution No', expr: 'v.resolution_no' },
      body: { key: 'body', label: 'Resolution', expr: 'v.body' },
      outcome: { key: 'outcome', label: 'Outcome', expr: 'v.outcome' },
      votesFor: { key: 'votesFor', label: 'For', expr: 'v.votes_for', type: 'number' },
      votesAgainst: { key: 'votesAgainst', label: 'Against', expr: 'v.votes_against', type: 'number' },
      votesAbstain: { key: 'votesAbstain', label: 'Abstained', expr: 'v.votes_abstain', type: 'number' },
      divisionCalled: { key: 'divisionCalled', label: 'Division Called', expr: 'v.division_called', type: 'boolean' },
      published: { key: 'published', label: 'Published', expr: 'v.published_at', type: 'datetime' },
    },
  },
  public_minutes: {
    code: 'public_minutes', label: 'Meeting Minutes (public items)',
    from: `property.v_public_minute_item v
           JOIN property.gov_meeting m ON m.id = v.meeting_id`,
    columns: {
      meeting: { key: 'meeting', label: 'Meeting', expr: 'm.reference' },
      meetingTitle: { key: 'meetingTitle', label: 'Meeting Title', expr: 'm.title' },
      meetingDate: { key: 'meetingDate', label: 'Meeting Date', expr: 'm.meeting_date', type: 'date' },
      itemNo: { key: 'itemNo', label: 'Item No', expr: 'v.item_no', type: 'number' },
      title: { key: 'title', label: 'Item', expr: 'v.title' },
      body: { key: 'body', label: 'Minute', expr: 'v.body' },
      minutesStatus: { key: 'minutesStatus', label: 'Minutes Status', expr: 'v.minutes_status' },
      published: { key: 'published', label: 'Published', expr: 'v.published_at', type: 'datetime' },
      confirmed: { key: 'confirmed', label: 'Confirmed', expr: 'v.confirmed_at', type: 'datetime' },
    },
  },
};
const BASE_WHERE: Record<string, string> = { customers: 'cu.is_active' };

const OPERATORS: Record<string, (col: string, ph: string) => string> = {
  eq: (c, ph) => `${c} = ${ph}`,
  ne: (c, ph) => `${c} <> ${ph}`,
  contains: (c, ph) => `${c}::text ILIKE '%' || ${ph} || '%'`,
  gt: (c, ph) => `${c} > ${ph}`,
  lt: (c, ph) => `${c} < ${ph}`,
  empty: (c) => `${c} IS NULL`,
  notEmpty: (c) => `${c} IS NOT NULL`,
};

/* Auto-discovery: which business tables/columns are safe to expose.
 *
 * THE DENYLIST IS FOR TABLES WITH NO LEGITIMATE REPORTING USE AT ALL — a
 * credential, a live session, a stored secret. It is deliberately NOT the place
 * to put data that is sensitive but reportable, and property.committee /
 * property.committee_member are the case that makes the distinction worth
 * writing down. That pair IS the entitlement to closed session papers, so it was
 * considered for this list; it does not belong here, for two reasons.
 *
 * First, a council's governance team legitimately reports on committee
 * composition — who chairs what, whose appointment lapses this term — and a
 * denylist cannot express "readable by the right person", only "readable by
 * nobody". Second, a denylist entry is defeated by a rename and says nothing
 * about WHY, so the next table that holds an entitlement arrives unlisted and
 * permissive. The expressive fix is a permission, and the entitlement register
 * is therefore mapped to governance.confidential in DATA_PERMISSION below.
 *
 * What this list is still doing is catching the tables where the answer really is
 * "nobody": portal credentials and sessions, and anything whose NAME says it
 * holds a password, a secret or a token. That is a blunt instrument that happens
 * to be right, and it stays. */
const DENY_TABLE = /(portal_account|portal_session|ai_config|_session|password|secret|token)/i;
const DENY_COL = /(password|secret|api_?key|token|hash|salt|data)$/i;
const SAFE_NAME = /^[a-z_][a-z0-9_]*$/;

/* =============================================================================
 * ONE COLUMN THAT IS NOT OFFERED AT ALL, AND WHY IT IS A COLUMN AND NOT A TABLE.
 *
 * `property.sent_message_part.content` is the RENDERED BODY of an email the
 * council sent — the html part and the plain-text part, as the resident received
 * them. Every marked notice's wording is in there a third time, after
 * notification_message.body and communication.body, and unlike either of those it
 * cannot be marked row by row: `uq_sent_message_part_sha` deduplicates parts by
 * sha256, so ONE row is the content of many sends to many people, and there is no
 * single marking that is true of it. A guard of the kind BODY_GUARDED applies
 * below has nothing to hang off.
 *
 * The table itself stays. `sent_message` and `sent_message_part` carry the facts a
 * correspondence team reports on — which email, to which address, when, whether it
 * was sent or failed and why, which template produced it, how big it was, when it
 * was disposed of — and those are the columns the retention and continuity reports
 * are built from. Taking the table away to protect one column is the mistake this
 * whole file is about: it would take the sent-mail register away from the people
 * whose job it is.
 *
 * SO WHAT IS GIVEN UP is reading the rendered message text through a list builder,
 * and nothing in the product reads it that way. There is exactly one read of the
 * archive, `SentMessageService.forCommunication`, whose FROM clause starts at
 * `property.communication` and which derives the marking through that row (see
 * migration 0280). A source that hands the same text back with no communication
 * row in sight is not a report anybody asked for; it is the archive read the
 * product deliberately does not have.
 * ===========================================================================*/
const DENY_TABLE_COL: Record<string, RegExp> = { sent_message_part: /^content$/ };

/* =============================================================================
 * A COLUMN WHOSE WORDING IS MORE THAN THE ROW — THE FIFTH DOOR ONTO A HOUSEHOLD'S
 * FINANCIAL CIRCUMSTANCES, AND THE LAST ONE ANYBODY HAS FOUND.
 *
 * ========================== WHAT WAS REACHABLE, AND BY WHOM ==================
 *
 * Deciding a rates hardship application writes the officer's own reason into the
 * notice the resident receives. `rates.hardship_read` governs that reason in the
 * rates module (hardship-access.ts), on the attachment route, in the records and
 * disposal file views, in the notice register (migration 0278) and on the
 * resident's communications timeline and the sent-copy archive (migration 0280).
 *
 * It did not govern it HERE. `dataPermissionForSource` maps `communication` to
 * `property.view` and `notification_*` to `notifications.view`, and `catalogue()`
 * discovers every BASE TABLE in the `property` schema with its text columns, so
 * both tables were offered in the builder with `body` in the column list. A
 * published list over either one handed the decision reason to any role holding
 * `lowcode.run` plus `property.view` — which is the shipped `read_only` role, the
 * counter — and any role holding `lowcode.*` could build one, which is the shipped
 * `records_officer`. Every other door was shut and this one was open, for every
 * resident in the council at once, as an exportable list.
 *
 * ===================== WHY NOT THE FIX THAT WORKED FOR HARDSHIP ==============
 *
 * `property.hardship_application` is behind `rates.hardship_read` at the SOURCE
 * (see DATA_PERMISSION below), and the comment there states the precondition that
 * makes a source-level permission the right instrument: every ROW of that table is
 * sensitive in the same way, so there is no majority of ordinary business being
 * locked away with the sensitive minority.
 *
 * That is exactly untrue here. `property.communication` is a council's whole
 * correspondence history — file notes, telephone calls, letters, inbound email,
 * every portal message — and `property.notification_message` is every notice it
 * has ever raised: bin days moved by a public holiday, permits about to expire,
 * invoices falling due. Hundreds of thousands of rows of ordinary council
 * business, of which the marked ones are a handful. Putting either table behind a
 * rates permission would take a council's own correspondence reporting away from
 * the people whose job it is, to protect twenty rows.
 *
 * ========================= WHAT IS DONE INSTEAD ==============================
 *
 * THE COLUMN IS NULLED FOR A MARKED ROW, and nothing else changes: every other
 * column of that row, and every column of every other row, is exactly what it was.
 * The row stays in the result, so a count is still a count — the truncation defect
 * this product has spent five passes removing is not reintroduced by a fix for
 * something else. Dropping the marked rows would have been simpler and worse.
 *
 * AND IT IS A PROPERTY OF THE SOURCE, NOT OF THE QUERY, which is the property the
 * governance views were chosen for and the only one worth having. The guard is
 * written into the column's `expr`, and `expr` is the ONLY thing this engine ever
 * emits: `buildSql` uses it for the select list, for the filter, for the sort, and
 * for anything later added that takes a column — a group, an aggregate, a computed
 * column. There is no path from a query definition to `c."body"` raw, because a
 * definition names a column KEY and the key resolves to the guarded expression.
 * A filter the query author chose is not an access control, because the next
 * author can change it; a guard the source carries cannot be written around.
 *
 * WHAT A QUERY GETS BACK, by the six ways the column can be asked for:
 *   • SELECT    — NULL in the cell for a marked row, the wording for every other.
 *   • FILTER    — `contains 'lost my job'` compares against NULL, which is never
 *                 true, so a marked row never matches and the result set is not an
 *                 oracle answering a word at a time.
 *   • SORT      — marked rows sort as NULL (ORDER BY … NULLS LAST), so position
 *                 carries nothing about the wording.
 *   • AGGREGATE — the engine has none today; when it gets one it will aggregate
 *                 the guarded expression, because that is the only expression
 *                 there is.
 *   • JOIN      — a definition cannot add one. The joins below are the source's
 *                 own and are fixed text.
 *   • CATALOGUE — the column is still offered, because it still works for the
 *                 ordinary rows that are almost all of them, and its LABEL says so
 *                 for a reader who would have some of it withheld. Offering a
 *                 source and then refusing it is the worse experience; offering a
 *                 column and quietly blanking part of it without saying why is the
 *                 same fault one level down.
 *
 * ===================== WHERE THE RULE COMES FROM =============================
 *
 * NOT FROM HERE. Two things are imported rather than restated, because a second
 * copy of an entitlement predicate is how one of them drifts:
 *
 *   • WHERE THE MARKING IS — `EFFECTIVE_MARKING` and `MARKING_JOINS` from
 *     communications/body-marking.ts, the same expression the resident's timeline
 *     and the sent copy read: the marking stored on the row, OR the marking on the
 *     notification_message the row's delivery belongs to, whichever says withhold.
 *     Its aliases (`c`, `d`, `nm`) are why the discovered table is aliased `c`
 *     here instead of the usual `t`, and why the notification_message source is
 *     aliased `nm` — so that `nm.body_permission` on that source is the same
 *     spelling as the second half of EFFECTIVE_MARKING rather than a third name
 *     for one column. The column itself is migration 0278's.
 *
 *   • WHO MAY READ ONE — `readableBodyMarkings` from
 *     notifications/message-sensitivity.ts, exactly as the notice register's own
 *     search predicate uses it: the closed vocabulary of markings, filtered
 *     through the one `hasPermission` in the product (so `*` and `rates.*` are
 *     honoured as they are everywhere else), bound as ONE array parameter. No
 *     second copy of `hasPermission` written in SQL, and no permission string
 *     typed in this file.
 *
 * FAIL-CLOSED ON A MARKING NOBODY KNOWS. The test is "the marking is NULL, or it
 * is one this reader may read" — not "it is not one this reader may not read". A
 * value that reached the column without being in BODY_MARKINGS is in nobody's set
 * and its wording is shown to nobody, which is the direction that has to fail in
 * and is the same answer the register's search gives.
 *
 * APPLIED TO EVERY READER, including one holding every marking. The guard is then
 * a no-op on their rows — they may read all of them — so what it costs is the
 * measured join and what it buys is ONE SQL shape: nobody can tell from a plan or
 * a timing which permissions the reader holds, and the unknown-marking case above
 * holds for administrators too.
 *
 * ========================== WHAT THIS COSTS =================================
 *
 * NOTHING AT ALL unless the guarded column is in the query. The joins live in
 * `Resolved.guardJoins` and buildSql appends them only when an expression that
 * needs them was actually emitted, so the correspondence report a council runs
 * every week — who was written to, on what channel, when, how it went — costs what
 * it cost before any of this: measured at 1.0 ms against 1.3 ms, and the
 * difference is the statement being one clause longer.
 *
 * WHEN THE COLUMN IS IN THE QUERY: two LEFT JOINs by primary key, and one string
 * comparison per row. Measured on 200,000 communication rows with 20,000
 * deliveries (PostgreSQL 16, LIMIT 1000, median of seven runs): select + sort
 * 33 ms → 64 ms, and the attacker's own shape — filter (ILIKE) AND sort on the
 * guarded column — 77 ms → 110 ms. About 0.16 microseconds per row scanned, no
 * extra round trip, and nothing per result row.
 *
 * A CORRELATED SUBQUERY in place of the joins was measured too and rejected. It is
 * cheaper when the column is only SELECTed (41 ms, because a select-list
 * expression is evaluated after LIMIT) and nine times worse when it is filtered or
 * sorted on (727 ms, one index lookup per row scanned) — and the filtered case is
 * the one an attacker chooses, so the shape was chosen for that one.
 *
 * ========================= AND NOT FROM THE RESIDENT =========================
 *
 * Nothing in the low-code engine is resident-facing: the query builder and the
 * published-query runtime are staff routes behind `lowcode.*` and `lowcode.run`,
 * and the resident portal reaches the low-code SCREENS only. The resident reads
 * their own decision in full through their own inbox, scoped to their own
 * customer_id, and nothing here touches that.
 * ===========================================================================*/
export interface BodyGuard {
  /** The alias the base table must take, so the imported expressions resolve. */
  alias: string;
  /** Extra FROM text the marking expression needs, or '' when it is on the row. */
  joins: string;
  /** SQL yielding the marking that governs this row's wording, or NULL. */
  marking: string;
  /** The columns that marking governs. */
  columns: string[];
  /** What the label says to a reader who would have some of it withheld. */
  note: string;
}
/* Exported so db/lowcodetest.js can hold it against the LIVE SCHEMA. The guard is
   written into a column's expression by NAME, and `resolveSource` steps over a
   name the table does not have rather than failing a query — which is right at
   run time (a council mid-migration must not get a 500 on a list) and silent,
   which is wrong at review time. A rename of `property.communication.body` would
   turn this guard off and change nothing else, so the suite asserts every table
   and every column named below still exists. */
export const BODY_GUARDED: Record<string, BodyGuard> = {
  /* The resident's communications timeline and the property's: what the council
     sent them and what they sent back. A marked row here is one the notification
     fan-out wrote — an SMS, or the transcript of an email — carrying the wording
     of a marked notice. Everything else on it stands, including the SUBJECT,
     which for a notice is its title ("Hardship application not approved"): that
     is the FACT of an application and its outcome, which hardship-access.ts
     deliberately keeps on `rates.view` so a counter officer can see that an
     arrangement is or is not in place. */
  communication: {
    alias: 'c', joins: MARKING_JOINS, marking: EFFECTIVE_MARKING,
    columns: ['body'], note: 'private wording withheld',
  },
  /* The notice register. The marking is on the row, captured at send time from
     the EVENT (migration 0278), so this source needs no join at all — and the
     alias is `nm` so that the expression is spelled the way the second half of
     EFFECTIVE_MARKING spells it. `title` is not guarded, for the reason above. */
  notification_message: {
    alias: 'nm', joins: '', marking: 'nm.body_permission',
    columns: ['body'], note: 'private wording withheld',
  },
};

function pretty(s: string) { return s.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()); }
function colType(dataType: string): string | undefined {
  if (['integer', 'bigint', 'smallint', 'numeric', 'double precision', 'real'].includes(dataType)) return 'number';
  if (dataType === 'date') return 'date';
  if (dataType.startsWith('timestamp')) return 'datetime';
  if (dataType === 'boolean') return 'boolean';
  return undefined;
}
/* COLUMNS THE APPLICATION USES IN THE BACKGROUND (11 November, Changes for
   Claude v1: "The COLUMNS option should include all relevant available table
   columns. Not necessarily the ones used in the background by the
   application"). Internal identifiers (uuid keys and references), full-text
   search vectors and row versions are not offered in the builder. They still
   RESOLVE, so a list saved before this keeps working; they are simply not
   listed for a new one. */
function technicalCol(dataType: string, udt: string, name: string): boolean {
  if (udt === 'uuid') return true;
  if (udt === 'tsvector' || dataType === 'tsvector') return true;
  if (/^(id|row_version|xmin|search_vector|search_text|tsv)$/.test(name)) return true;
  return false;
}
function includeCol(dataType: string, udt: string, name: string, table: string): boolean {
  if (['bytea', 'json', 'jsonb', 'ARRAY', 'USER-DEFINED'].includes(dataType) && udt !== 'citext') return false;
  if (udt === 'bytea') return false;
  if (DENY_COL.test(name)) return false;
  // One named column on one named table, with its reasoning above DENY_TABLE_COL.
  // Here rather than in discoverColumns so the catalogue and the resolver cannot
  // come to disagree about what exists — the whole point of them sharing this.
  if (DENY_TABLE_COL[table]?.test(name)) return false;
  return true;
}

/**
 * The guard this source carries for THIS reader, or null if it carries none.
 *
 * Returned for every reader, including one who may read every marking: see "APPLIED
 * TO EVERY READER" on BODY_GUARDED. `readable` is the markings this reader may
 * read, computed through the one `hasPermission` and bound as one array parameter.
 */
function bodyGuardFor(table: string, permissions: string[]): (BodyGuard & { readable: string[] }) | null {
  const g = BODY_GUARDED[table];
  if (!g) return null;
  return { ...g, readable: readableBodyMarkings(permissions) };
}

/**
 * Would this guard actually withhold anything from this reader?
 *
 * Only the LABEL asks. The SQL is emitted the same way for everybody (one shape,
 * see BODY_GUARDED), but telling a reader who holds every marking that a column's
 * wording is withheld would be a false statement on their screen, and a column
 * label that cries wolf is how an officer learns to ignore the one that means it.
 */
function guardWithholds(readable: string[]): boolean {
  return readable.length < BODY_MARKINGS.length;
}

/**
 * The guarded form of one column expression.
 *
 * `$${n}` is the source's own bound parameter (Resolved.params), so this is the
 * same value however many times the expression is emitted and whichever clause it
 * lands in. NULL marking, or a marking in the reader's set, yields the wording;
 * anything else — including a marking this build has never heard of — yields NULL.
 */
function guardedExpr(g: BodyGuard, expr: string, paramIndex: number): string {
  return `CASE WHEN ${g.marking} IS NULL OR ${g.marking} = ANY(${sourceParam(paramIndex)}::text[]) THEN ${expr} END`;
}

/**
 * The placeholder a SOURCE's expression writes for its own bound value.
 *
 * Replaced with a real `$n` by buildSql, after the filter values are bound and
 * only in the clauses that actually emitted it. A colon token cannot collide with
 * anything else this file generates (the `::text` casts are two colons and no
 * name), and nothing a caller supplies ever reaches an expression — a definition
 * names a column key, and the key resolves to an expression written here.
 */
function sourceParam(i: number): string { return `:__source_param_${i}`; }

/** All safe columns for one discovered table, as an expression map. */
async function discoverColumns(run: Runner, table: string, alias: string): Promise<Record<string, Col>> {
  const rows = await run(
    `SELECT column_name AS name, data_type AS dt, udt_name AS udt
       FROM information_schema.columns WHERE table_schema='property' AND table_name=$1 ORDER BY ordinal_position`, [table]);
  const cols: Record<string, Col> = {};
  for (const r of rows as any[]) {
    if (!SAFE_NAME.test(r.name) || !includeCol(r.dt, r.udt, r.name, table)) continue;
    cols[r.name] = { key: r.name, label: pretty(r.name), expr: `${alias}."${r.name}"`, type: colType(r.dt), hidden: technicalCol(r.dt, r.udt, r.name) || undefined };
  }
  return cols;
}

/* THE MAIN TABLE OF A CURATED SOURCE, for adding the rest of its columns. A
   curated source lists a hand-picked few with friendly joins; the others on the
   same table are added after them, with a key of their own (`x_<column>`), so
   a council can report on any of them without a curated list growing by hand. */
function curatedBase(src: Resolved): { table: string; alias: string } | null {
  const m = /^\s*property\.([a-z_][a-z0-9_]*)\s+([a-z_][a-z0-9_]*)/i.exec(src.from);
  return m ? { table: m[1], alias: m[2] } : null;
}
function withCuratedExtras(src: Resolved, extra: Record<string, Col>): Resolved {
  const have = new Set(Object.values(src.columns).map((c) => c.expr.replace(/\s+/g, '').replace(/"/g, '')));
  const columns: Record<string, Col> = { ...src.columns };
  for (const c of Object.values(extra)) {
    if (c.hidden) continue;
    if (have.has(c.expr.replace(/\s+/g, '').replace(/"/g, ''))) continue;
    columns[`x_${c.key}`] = { ...c, key: `x_${c.key}` };
  }
  return { ...src, columns };
}

/* RELATED DATA, FROM A SECOND TABLE (11 November, Changes for Claude v1: "A
   list and report from multiple sources would be very useful"). A discovered
   table that references another table (customer_id, property_id, type_id …)
   can bring that table's columns into the same list, joined on the reference.
   Only real foreign keys in the property schema are offered, so a join is
   always on a key the database itself guarantees, and the caller must be
   allowed to read the joined table too (checked by the query service). */
export type Relation = { fk: string; table: string; label: string };
export async function relationsOf(run: Runner, table: string): Promise<Relation[]> {
  const rows = await run(
    `SELECT a.attname AS fk, rt.relname AS ref
       FROM pg_constraint c
       JOIN pg_class t ON t.oid = c.conrelid JOIN pg_namespace tn ON tn.oid = t.relnamespace
       JOIN pg_class rt ON rt.oid = c.confrelid JOIN pg_namespace rn ON rn.oid = rt.relnamespace
       JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
       JOIN pg_attribute ra ON ra.attrelid = c.confrelid AND ra.attnum = c.confkey[1]
      WHERE c.contype = 'f' AND array_length(c.conkey, 1) = 1 AND tn.nspname = 'property' AND rn.nspname = 'property'
        AND t.relname = $1 AND ra.attname = 'id'
      ORDER BY a.attnum`, [table]).catch(() => []);
  return (rows as any[])
    .filter((r) => SAFE_NAME.test(r.fk) && SAFE_NAME.test(r.ref) && !DENY_TABLE.test(r.ref) && !BODY_GUARDED[r.ref])
    .map((r) => ({ fk: r.fk, table: r.ref, label: `${pretty(String(r.fk).replace(/_id$/, ''))} (${pretty(r.ref)})` }));
}

/**
 * Resolve a source code (curated or `table:<name>`) to its FROM + columns.
 *
 * `permissions` is the signed-in reader's own set and is REQUIRED, not optional.
 * It decides which markings the guarded columns will yield their wording for, and
 * an optional set whose absence skips that is the latent defect the comment on
 * LowcodeQueryService.assertMaySee is about: it makes forgetting silent and the
 * compiler cannot help. An internal caller with no user passes `[]`, which is the
 * safe direction — every marked row is withheld.
 */
export async function resolveSource(run: Runner, code: string, permissions: string[], opts: { joins?: string[] } = {}): Promise<Resolved | null> {
  if (CURATED[code]) {
    const base = curatedBase(CURATED[code]);
    if (!base) return CURATED[code];
    return withCuratedExtras(CURATED[code], await discoverColumns(run, base.table, base.alias));
  }
  if (DC_CURATED[code]) return DC_CURATED[code];
  if (code.startsWith('table:')) {
    const table = code.slice(6);
    if (!SAFE_NAME.test(table) || DENY_TABLE.test(table)) return null;
    const exists = await run(`SELECT 1 FROM information_schema.tables WHERE table_schema='property' AND table_type='BASE TABLE' AND table_name=$1`, [table]);
    if (!exists.length) return null;
    const guard = bodyGuardFor(table, permissions);
    const alias = guard ? guard.alias : 't';
    const columns = await discoverColumns(run, table, alias);
    if (!Object.keys(columns).length) return null;
    if (guard) {
      for (const key of guard.columns) {
        const col = columns[key];
        if (!col) continue;  // the column was dropped, or renamed out from under us
        col.expr = guardedExpr(guard, col.expr, 0);  // index into Resolved.params
        if (guardWithholds(guard.readable)) col.label = `${col.label} (${guard.note})`;
      }
    }
    /* Related data: each requested reference adds its table's columns, keyed
       `<reference>__<column>`, joined on the reference. Unknown references are
       ignored here and refused by validateDef, which names them. */
    let from = `property."${table}" ${alias}`;
    const joinTables: string[] = [];
    const wanted = Array.isArray(opts.joins) ? opts.joins.filter((j) => SAFE_NAME.test(String(j))).slice(0, 6) : [];
    if (wanted.length) {
      const rels = await relationsOf(run, table);
      for (const fk of wanted) {
        const rel = rels.find((x) => x.fk === fk);
        if (!rel) continue;
        const ja = `j_${fk}`;
        const jcols = await discoverColumns(run, rel.table, ja);
        for (const c of Object.values(jcols)) {
          if (c.hidden) continue;
          columns[`${fk}__${c.key}`] = { ...c, key: `${fk}__${c.key}`, label: `${pretty(fk.replace(/_id$/, ''))}: ${c.label}` };
        }
        from += ` LEFT JOIN property."${rel.table}" ${ja} ON ${ja}.id = ${alias}."${fk}"`;
        joinTables.push(`table:${rel.table}`);
      }
    }
    return {
      code, label: `Table: ${pretty(table)}`,
      from,
      guardJoins: guard?.joins || undefined,
      columns,
      params: guard ? [guard.readable] : [],
      joinTables,
    };
  }
  return null;
}

/**
 * The full source catalogue for the builder — curated + every safe table,
 * MINUS the sources this caller could not query if they chose one.
 *
 * `may` is the caller's own permission test (see dataPermissionForSource);
 * LowcodeQueryService builds it from the signed-in user's permission set. It is
 * applied here rather than in the browser for two reasons, and the second is the
 * one that matters: offering a source and then answering 403 on Run Preview is a
 * worse experience than not offering it, AND a catalogue entry is itself a
 * disclosure. "Table: Committee Member" in a dropdown tells a person who may not
 * read a closed session that the council keeps a register of who may, and its
 * column list tells them what is in it. That is how property.committee and
 * property.committee_member arrived in this dropdown the day migration 0269
 * created them, without anybody deciding they should be reportable.
 *
 * `may` is optional only so an internal caller with no user (a test harness, a
 * future scheduled job) is not silently handed an empty catalogue; every HTTP
 * path passes it.
 */
export async function catalogue(run: Runner, may: ((sourceCode: string) => boolean) | undefined, permissions: string[]) {
  const rows = await run(
    `SELECT c.table_name AS tbl, c.column_name AS name, c.data_type AS dt, c.udt_name AS udt
       FROM information_schema.columns c
       JOIN information_schema.tables t ON t.table_schema=c.table_schema AND t.table_name=c.table_name AND t.table_type='BASE TABLE'
      WHERE c.table_schema='property' ORDER BY c.table_name, c.ordinal_position`);
  const byTable = new Map<string, Array<{ key: string; label: string; type: string }>>();
  /* The column list a caller is shown has to be the column list they would get,
     including what a guarded column's LABEL says about itself — see the catalogue
     line in the six-ways table on BODY_GUARDED. Same `permissions`, same
     `bodyGuardFor`, same suffix as resolveSource; the two read the same registry
     so a column cannot be described one way here and another way there. */
  const guards = new Map<string, ReturnType<typeof bodyGuardFor>>();
  const guardOf = (tbl: string) => {
    if (!guards.has(tbl)) guards.set(tbl, bodyGuardFor(tbl, permissions));
    return guards.get(tbl)!;
  };
  for (const r of rows as any[]) {
    if (DENY_TABLE.test(r.tbl) || !SAFE_NAME.test(r.tbl)) continue;
    if (!SAFE_NAME.test(r.name) || !includeCol(r.dt, r.udt, r.name, r.tbl)) continue;
    if (technicalCol(r.dt, r.udt, r.name)) continue;
    if (!byTable.has(r.tbl)) byTable.set(r.tbl, []);
    const g = guardOf(r.tbl);
    const guarded = !!g && g.columns.includes(r.name) && guardWithholds(g.readable);
    byTable.get(r.tbl)!.push({
      key: r.name,
      label: guarded ? `${pretty(r.name)} (${g!.note})` : pretty(r.name),
      type: colType(r.dt) || 'text',
    });
  }
  const allowed = (code: string) => !may || may(code);
  /* The curated sources carry the rest of their main table's columns as well
     (x_<column>), from the same column list, so the builder and the resolver
     agree on what exists. */
  const extrasFor = (s: Resolved) => {
    const base = curatedBase(s);
    if (!base || !CURATED[s.code]) return [] as Array<{ key: string; label: string; type: string }>;
    const have = new Set(Object.values(s.columns).map((c) => c.expr.replace(/\s+/g, '').replace(/"/g, '')));
    return (byTable.get(base.table) || [])
      .filter((c) => !have.has(`${base.alias}.${c.key}`))
      .map((c) => ({ key: `x_${c.key}`, label: c.label, type: c.type }));
  };
  const curated = [...Object.values(CURATED), ...Object.values(DC_CURATED)].filter((s) => allowed(s.code))
    .map((s) => ({ code: s.code, label: s.label, curated: true, relations: [] as Array<Relation & { columns: Array<{ key: string; label: string; type: string }> }>,
      columns: [...Object.values(s.columns).map((c) => ({ key: c.key, label: c.label, type: c.type || 'text' })), ...extrasFor(s)] }));
  /* Related tables for each discovered source, read once for the whole schema. */
  const fkRows = await run(
    `SELECT t.relname AS tbl, a.attname AS fk, rt.relname AS ref
       FROM pg_constraint c
       JOIN pg_class t ON t.oid = c.conrelid JOIN pg_namespace tn ON tn.oid = t.relnamespace
       JOIN pg_class rt ON rt.oid = c.confrelid JOIN pg_namespace rn ON rn.oid = rt.relnamespace
       JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
       JOIN pg_attribute ra ON ra.attrelid = c.confrelid AND ra.attnum = c.confkey[1]
      WHERE c.contype = 'f' AND array_length(c.conkey, 1) = 1 AND tn.nspname = 'property' AND rn.nspname = 'property' AND ra.attname = 'id'
      ORDER BY t.relname, a.attnum`).catch(() => [] as any[]);
  const relsByTable = new Map<string, Relation[]>();
  for (const r of fkRows as any[]) {
    if (!SAFE_NAME.test(r.fk) || !SAFE_NAME.test(r.ref) || DENY_TABLE.test(r.ref) || BODY_GUARDED[r.ref]) continue;
    if (!allowed(`table:${r.ref}`) || !byTable.has(r.ref)) continue;
    if (!relsByTable.has(r.tbl)) relsByTable.set(r.tbl, []);
    relsByTable.get(r.tbl)!.push({ fk: r.fk, table: r.ref, label: `${pretty(String(r.fk).replace(/_id$/, ''))} (${pretty(r.ref)})` });
  }
  const discovered = [...byTable.entries()].filter(([tbl, cols]) => cols.length > 0 && allowed(`table:${tbl}`))
    .map(([tbl, cols]) => ({ code: `table:${tbl}`, label: `Table: ${pretty(tbl)}`, curated: false, columns: cols,
      relations: (relsByTable.get(tbl) || []).map((rel) => ({ ...rel,
        columns: (byTable.get(rel.table) || []).map((c) => ({ key: `${rel.fk}__${c.key}`, label: `${pretty(rel.fk.replace(/_id$/, ''))}: ${c.label}`, type: c.type })) })) }));
  return { operators: Object.keys(OPERATORS), sources: [...curated, ...discovered] };
}

/* =============================================================================
 * WHO MAY RUN A PUBLISHED QUERY
 *
 * A published query is not one report — it is a SELECT over almost any business
 * table, chosen by whoever built it. So "may this person run published lists?"
 * is the wrong question on its own: answering yes once would hand a person with
 * no rates permission a rates report, and a person with no customer permission
 * the whole customer register (names, emails, mobiles). That is exactly what
 * happened: a role with ZERO permissions was refused by /api/customers/search
 * and answered by /api/meta/runtime/queries/<key> with the same data.
 *
 * So the gate is TWO parts, and both must pass:
 *
 *   1. `lowcode.run` — a baseline "may use the published low-code runtime at
 *      all", checked by the guard on the runtime controllers. It is the switch
 *      an administrator turns off for a role that should never see configurable
 *      lists, and it is what stops a permission-less account dead.
 *
 *   2. THE PERMISSION OF THE DATA THE QUERY READS — derived here from the
 *      query's source table. Running a query over property.customer requires
 *      `customers.view`, over property.rate_assessment `rates.view`, and so on:
 *      the same permission the hand-written screen for that data requires. A
 *      published query therefore cannot be used to go around a module
 *      permission, which is the only property that actually makes the runtime
 *      safe to leave open to ordinary staff.
 *
 * The mapping is by table-name prefix because that is how this schema is
 * organised (sr_*, rate_*, waste_*, venue_*, da_*, engagement_*, …) and because
 * a hand-maintained per-table list would go stale the first time somebody added
 * a table — silently, and in the permissive direction.
 *
 * ANYTHING WE CANNOT CLASSIFY FALLS BACK TO `lowcode.view`, i.e. only a
 * low-code administrator may run it. That is deliberately the restrictive
 * default: a new table nobody has classified must not become readable by every
 * staff member simply because nobody thought about it. If a council needs a
 * list over such a table for ordinary staff, the fix is to add the table's
 * module to the map below — a code change with a reviewer, not an accident.
 * ===========================================================================*/
const DATA_PERMISSION: Array<[RegExp, string]> = [
  // Service requests / CRM
  [/^(sr_|service_request)/, 'requests.view'],
  // Customers, and the resident-portal records that hang off a customer
  [/^(customer|portal_)/, 'customers.view'],
  // Property register, land, valuation, and the registers served by the same
  // module (animals, documents, attachments, communications)
  [/^(property|parcel|street|suburb|subdivision|valuation|title_type|unit_type|level_type|improvement|rating_|dangerous_dog|document|attachment|communication)/, 'property.view'],
  /* A RESIDENT'S FINANCIAL CIRCUMSTANCES, BEFORE THE REST OF RATES, because the
     rates rule below would otherwise claim it at `rates.view` and this is the same
     disclosure by another door. `property.hardship_application` carries the reason
     for hardship in the resident's own words, the household's income and expenses
     line by line, the pension type, the Centrelink reference and the pensioner
     concession card number. A source-level permission is exactly the right
     instrument for it, in the way it is not for property.agenda_item: every ROW of
     this table is sensitive in the same way, so there is no majority of ordinary
     business being locked away with the sensitive minority.

     THIS WAS NOT THEORETICAL. The shipped `read_only` role holds `rates.view` and
     `lowcode.run`, so a counter officer could RUN a published query over the whole
     register; the shipped `records_officer` role holds `rates.view` and `lowcode.*`,
     so it could BUILD one. Both are exactly the combination the governance comment
     above says to look for, in a different module. The catalogue entry was a
     disclosure on its own terms too: "Table: Hardship Application" in a dropdown,
     with its column list, tells an officer what the council records about a
     ratepayer's household even before anybody runs it.

     `hardship_` rather than `hardship_application` on purpose: a future
     hardship_review or hardship_document table lands on the sharper permission
     without anybody remembering to add it, which is the direction this has to fail
     in. The permission string is imported rather than typed, so it is the same one
     the rates controller and the attachments route ask for. */
  [/^hardship_/, HARDSHIP_CIRCUMSTANCES],
  // Rates and everything a ratepayer's account is made of
  [/^(rate|assessment_|instalment_plan|payment_arrangement|recovery_action|hardship_|direct_debit_run|permissible_income)/, 'rates.view'],
  // Corporate finance: AR/AP, ledger, budgets, treasury, fees and receipting
  [/^(ar_|ap_|gl_|bank_|budget|financial_year|bas_period|investment|borrowing|reserve|grant_|contribution_|allocation_|cost_driver|fee|payment_|certificate)/, 'finance.view'],
  [/^waste_/, 'waste.view'],
  // venue_* and the driving range, which is served by the venue controller
  [/^(venue|range_)/, 'venue.view'],
  [/^permit/, 'permits.view'],
  [/^(da_|planning_|application$|applicant$|approval_request$)/, 'planning.view'],
  // Developer contributions infrastructure projects (0461)
  [/^infrastructure_project/, 'planning.view'],
  [/^appointment/, 'appointments.view'],
  [/^(engagement_|community_)/, 'community.view'],
  [/^notification_/, 'notifications.view'],
  /* THE PRIVACY MODULE'S OWN REGISTERS, found by the sweep that followed the
     communication guard below and fixed in the same pass, because it is the same
     defect one table along.

     `erasure_request`, `erasure_target` and `erasure_event` matched no pattern
     here, so they fell through to `lowcode.view` — which is written as the
     restrictive default and IS restrictive for a table nobody has classified, but
     is not the permission this data actually has. Reading an erasure request is
     `privacy.view` (the @PermModule default on privacy/privacy.controller.ts), and
     `erasure_request.assessment_notes` and `.decision_reason` are the privacy
     officer's written assessment of one named resident's request to be erased:
     why it was refused, which legal hold stopped it, what else the council knows
     about them. Migration 0127 grants `lowcode.*` to the shipped `records_officer`
     role, which does NOT hold `privacy.view` — so that role could read the whole
     register through a list while being refused every privacy screen.

     This is not the low-code layer being stricter or looser than the module; it is
     the layer asking for the SAME permission the hand-written screen asks for,
     which is the whole premise of this map. The privacy team, who hold
     `privacy.view`, gain the register in the builder, which they could not build
     over before. */
  [/^erasure_/, 'privacy.view'],
  [/^(procurement_|purchase_|goods_receipt)/, 'procurement.view'],
  [/^kb_/, 'kb.view'],
  [/^asset/, 'assets.view'],
  // People: HR, payroll, rostering, performance, WHS — the most sensitive
  // non-resident data in the system.
  [/^(employee|position|org_unit|payslip|pay_run|pay_rate|payg_|salary_|timesheet|roster_|perf_|onboarding|offboarding|job_requisition|hr_|award_rule|stp_|whs_)/, 'people.view'],
];

/* =============================================================================
 * GOVERNANCE — THE ONE FAMILY WHERE THE FALL-THROUGH HAS TO BE THE *STRONGER*
 * PERMISSION, NOT THE WEAKER ONE.
 *
 * WHAT WAS REACHABLE, AND BY WHOM. The prefix map above has no pattern for
 * gov_*, agenda_*, governance_*, committee or councillor, so every table in the
 * Council Meeting Management module fell through to `lowcode.view`. That default
 * is written as restrictive, and for a new rates table it is; for this module it
 * was the widest hole in the product. A role holding the low-code builder
 * permission and no governance permission at all — refused /api/governance/
 * reports with a 403 — read, through POST /api/meta/queries/preview:
 *
 *   · all twelve is_confidential_only sections of property.gov_report_section,
 *     which is where the schedule of tendered rates, the evaluation panel's
 *     scores and the advice of the council's solicitors live;
 *   · every confidential agenda item title together with its s 10A(2) closure
 *     ground, and a closure ground plus a title is the closed session's subject;
 *   · the bodies of the confidential resolutions that the public decision
 *     register in migration 0205 exists to keep off the record.
 *
 * The shipped `records_officer` role holds exactly that combination —
 * `lowcode.*` (migration 0127), `governance.view` and `governance.edit` (seed
 * 0091) and NOT `governance.confidential`, which seed 0091 says in as many words
 * is never granted automatically. So this was not a theoretical role.
 *
 * THE MAPPING, AND WHY IT IS AN ALLOW-LIST RATHER THAN A DENY-LIST. Everything
 * in the governance family needs `governance.confidential` EXCEPT the tables
 * named below, which carry no meeting content. The direction is deliberate: in a
 * module where most tables hold closed-session material, a table nobody has
 * classified must land on the stronger permission, so that the next governance
 * table somebody adds is unreadable until a reviewer decides otherwise. That is
 * the same argument the comment above makes for `lowcode.view` being the general
 * default, applied to a family where "unclassified" means something different.
 *
 * WHAT ABOUT THE TABLES THAT HOLD BOTH, ROW BY ROW. property.agenda_item is
 * mostly ordinary public business with a confidential minority;
 * property.gov_resolution and property.gov_minute_item are the same. A
 * source-level permission cannot express a row-level rule, and the only safe
 * source-level answer for a table containing ANY closed-session row is the
 * stronger permission — a filter the person who built the query chose is not an
 * access control, because the next person can change it.
 *
 * That would take meeting reporting away from the governance officers who need
 * it, so the low-code layer is instead pointed at the three PUBLIC VIEWS from
 * migration 0205, offered as the curated sources public_agenda, public_decisions
 * and public_minutes at `governance.view`. See the comment on them in CURATED
 * above: that is what those views are for, and it is the answer to "can a
 * council still report on its meetings" — yes, and with better labels than the
 * base tables gave.
 *
 * WHY committee AND committee_member ARE ON THE CONFIDENTIAL SIDE even though a
 * staff screen shows one committee's membership at `governance.view`. The
 * register is the entitlement itself: CommitteeService already refuses to WRITE
 * it without `governance.confidential`, on the stated reasoning that you should
 * not hand out access to papers you may not read. Reading it here is not the
 * same act as reading it there, either — /api/governance/committees/:id/members
 * answers about one committee to somebody looking at that committee, while a
 * query over committee_member exports the council's whole entitlement map in one
 * list, which is a different disclosure with a different audience.
 * ===========================================================================*/
const GOVERNANCE_PUBLIC_SOURCES = new Set(['public_agenda', 'public_decisions', 'public_minutes']);
const GOVERNANCE_FAMILY = /^(gov_|governance_|agenda_|committee$|committee_member$|councillor$|meeting_type$)/;
/* The governance tables that carry no closed-session material: the module's
   reference data and configuration, the meeting register itself (whose title,
   date, place and deadlines are the public notice), attendance (which is
   recorded in the published minutes), the record of what was published, the
   approval-chain configuration, and the elected members register, whose names,
   wards and contact details a council publishes on its website. Each of these is
   already readable at `governance.view` through a hand-written screen, which is
   the test the comment at the top of this section sets for the whole map. */
const GOVERNANCE_NO_CLOSED_SESSION = new Set([
  'meeting_type', 'agenda_section', 'governance_ruleset', 'governance_closure_ground',
  'gov_settings', 'gov_records_config', 'gov_meeting', 'gov_meeting_attendance',
  'gov_publication', 'gov_approval_chain', 'gov_approval_chain_step', 'councillor',
]);

/** Which permission a person must hold to run a query over this source. */
export function dataPermissionForSource(code: string): string {
  if (code === 'customers') return 'customers.view';
  if (code === 'service_requests') return 'requests.view';
  /* The developer contributions reports (dc-lists.ts): the permission the
     Developer Contributions screens ask for. */
  if (String(code || '').startsWith('dc_') && DC_CURATED[code]) return 'planning.view';
  if (GOVERNANCE_PUBLIC_SOURCES.has(code)) return 'governance.view';
  const table = String(code || '').startsWith('table:') ? String(code).slice(6) : '';
  if (GOVERNANCE_FAMILY.test(table)) {
    return GOVERNANCE_NO_CLOSED_SESSION.has(table) ? 'governance.view' : 'governance.confidential';
  }
  for (const [re, perm] of DATA_PERMISSION) if (re.test(table)) return perm;
  return 'lowcode.view';
}

export interface Filter { field: string; op: string; value?: any; param?: boolean; label?: string }
/* GROUPING, CHARTS AND RELATED DATA (11 November, Changes for Claude v1).
   `groupBy` turns the list into one row per value of a column with a count (or
   a total, average, smallest or largest of a number column); a date column can
   be grouped by day, month or year. `chart` and `layout` say how the result is
   drawn (bar, line, pie or donut; the list, the chart or both) and are read by
   the screen, not by the SQL. `joins` brings in related tables. */
export interface QueryDef {
  source: string; columns?: string[]; filters?: Filter[]; sort?: Array<{ field: string; dir: string }>; limit?: number;
  joins?: string[];
  groupBy?: string; groupDate?: 'day' | 'month' | 'year';
  aggregate?: { fn: 'count' | 'sum' | 'avg' | 'min' | 'max'; field?: string };
  chart?: { type: 'bar' | 'line' | 'pie' | 'donut'; label?: string; value?: string } | null;
  layout?: 'list' | 'chart' | 'both';
}
const AGG_FN: Record<string, string> = { count: 'count', sum: 'sum', avg: 'avg', min: 'min', max: 'max' };
const AGG_LABEL: Record<string, string> = { count: 'Count', sum: 'Total', avg: 'Average', min: 'Smallest', max: 'Largest' };
export interface ValidationResult { ok: boolean; errors: string[] }

export function validateDef(resolved: Resolved | null, def: any): ValidationResult {
  const errors: string[] = [];
  if (!def || typeof def !== 'object') return { ok: false, errors: ['Query definition must be an object.'] };
  if (!resolved) return { ok: false, errors: [`Unknown or not-allowed data source "${def.source}".`] };
  const cols = resolved.columns;
  for (const c of def.columns || []) if (!cols[c]) errors.push(`Unknown column "${c}".`);
  for (const f of def.filters || []) {
    if (!cols[f.field]) errors.push(`Filter references unknown column "${f.field}".`);
    if (!OPERATORS[f.op]) errors.push(`Unknown filter operator "${f.op}".`);
  }
  for (const s of def.sort || []) {
    if (!cols[s.field]) errors.push(`Sort references unknown column "${s.field}".`);
    if (s.dir && !['asc', 'desc'].includes(String(s.dir).toLowerCase())) errors.push('Sort direction must be asc or desc.');
  }
  if (def.limit !== undefined && (typeof def.limit !== 'number' || def.limit <= 0)) errors.push('limit must be a positive number.');
  for (const j of def.joins || []) if (!Object.keys(cols).some((k) => k.startsWith(`${j}__`))) errors.push(`Related data "${j}" is not available for this source.`);
  if (def.groupBy) {
    if (!cols[def.groupBy]) errors.push(`Group by references unknown column "${def.groupBy}".`);
    if (def.groupDate && !['day', 'month', 'year'].includes(def.groupDate)) errors.push('Group dates by day, month or year.');
    const a = def.aggregate;
    if (a) {
      if (!AGG_FN[a.fn]) errors.push(`Unknown summary "${a.fn}".`);
      if (a.fn !== 'count' && (!a.field || !cols[a.field])) errors.push('Choose the number column to total, average or compare.');
    }
  }
  if (def.chart && !['bar', 'line', 'pie', 'donut'].includes(def.chart.type)) errors.push('The chart is a bar, line, pie or donut chart.');
  if (def.layout && !['list', 'chart', 'both'].includes(def.layout)) errors.push('Show the list, the chart, or both.');
  return { ok: errors.length === 0, errors };
}

/** Build parameterised SQL. `runtimeParams` supply values for the "ask at runtime"
 *  (param) filters, keyed by field; empty/absent means that filter is skipped. */
export function buildSql(resolved: Resolved, def: QueryDef, runtimeParams: Record<string, any> = {}): { sql: string; params: any[]; columns: Col[]; runtimeFilters: Array<{ field: string; label: string; op: string }> } {
  const v = validateDef(resolved, def);
  if (!v.ok) throw new Error(v.errors.join('; '));
  const grouped = !!def.groupBy && !!resolved.columns[def.groupBy];
  const chosen = grouped ? [def.groupBy as string] : (def.columns && def.columns.length ? def.columns : Object.keys(resolved.columns).filter((k) => !resolved.columns[k].hidden)).filter((c) => resolved.columns[c]);
  let groupExpr = '';
  let aggExpr = '';
  let aggLabel = '';
  if (grouped) {
    const g = resolved.columns[def.groupBy as string];
    groupExpr = g.expr;
    if (def.groupDate && (g.type === 'date' || g.type === 'datetime')) {
      const fmt = def.groupDate === 'year' ? 'YYYY' : def.groupDate === 'month' ? 'YYYY-MM' : 'YYYY-MM-DD';
      groupExpr = `to_char(date_trunc('${def.groupDate}', ${g.expr}), '${fmt}')`;
    }
    const a = def.aggregate && AGG_FN[def.aggregate.fn] ? def.aggregate : { fn: 'count' as const };
    if (a.fn === 'count' || !a.field || !resolved.columns[a.field]) { aggExpr = 'count(*)'; aggLabel = 'Count'; }
    else {
      const num = `(${resolved.columns[a.field].expr})::numeric`;
      aggExpr = a.fn === 'avg' ? `round(avg(${num}), 2)` : `${AGG_FN[a.fn]}(${num})`;
      aggLabel = `${AGG_LABEL[a.fn]} ${resolved.columns[a.field].label}`;
    }
  }
  const selectList = grouped
    ? `${groupExpr} AS "${def.groupBy}", ${aggExpr} AS "__value"`
    : chosen.map((c) => `${resolved.columns[c].expr} AS "${c}"`).join(', ');

  const params: any[] = [];
  const where: string[] = [];
  if (BASE_WHERE[resolved.code]) where.push(BASE_WHERE[resolved.code]);
  const runtimeFilters: Array<{ field: string; label: string; op: string }> = [];
  for (const f of def.filters || []) {
    const col = resolved.columns[f.field].expr;
    const op = OPERATORS[f.op];
    if (f.op === 'empty' || f.op === 'notEmpty') { where.push(op(col, '')); continue; }
    let val: any;
    if (f.param) {
      runtimeFilters.push({ field: f.field, label: f.label || resolved.columns[f.field].label, op: f.op });
      val = runtimeParams[f.field];
      if (val === undefined || val === null || String(val).trim() === '') continue; // no value → skip
    } else {
      val = f.value;
    }
    params.push(val); where.push(op(col, `$${params.length}`));
  }
  const order = grouped
    ? [((def.sort || []).find((s) => s.field === def.groupBy) ? `1 ${String((def.sort || []).find((s) => s.field === def.groupBy)!.dir).toLowerCase() === 'asc' ? 'ASC' : 'DESC'} NULLS LAST` : (def.groupDate ? '1 ASC NULLS LAST' : '2 DESC NULLS LAST'))]
    : (def.sort || []).filter((s) => resolved.columns[s.field])
      .map((s) => `${resolved.columns[s.field].expr} ${String(s.dir).toLowerCase() === 'asc' ? 'ASC' : 'DESC'} NULLS LAST`);
  const limit = Math.max(1, Math.min(1000, def.limit || 100));

  /* Does anything in this statement name one of the source's own values? If not,
     the source's guard joins are dead weight and are left off entirely — see
     Resolved.guardJoins. */
  const emitted = [selectList, ...where, ...order].join(' ');
  const usesSource = (resolved.params || []).some((_v, i) => emitted.includes(sourceParam(i)));

  let sql = `SELECT ${selectList} FROM ${resolved.from}${usesSource && resolved.guardJoins ? ` ${resolved.guardJoins}` : ''}`
    + (where.length ? ` WHERE ${where.join(' AND ')}` : '')
    + (grouped ? ' GROUP BY 1' : '')
    + (order.length ? ` ORDER BY ${order.join(', ')}` : '')
    + ` LIMIT ${limit}`;

  /* THE SOURCE'S OWN VALUES, BOUND LAST AND ONLY WHERE THEY APPEAR.
     A guarded column writes a token (see `sourceParam`) rather than a number,
     because it cannot know how many filter values will precede it and because the
     statement may not mention it at all — a correspondence report that lists the
     subject, the channel and the delivery outcome and never asks for the wording
     is the ordinary case, and binding a value nothing references is a bind-time
     error on a list that should simply run. Every use of one token in one
     statement becomes the same `$n`, which is the property the whole shape rests
     on: select list, filter and sort compare against the SAME set of markings. */
  (resolved.params || []).forEach((value, i) => {
    const token = sourceParam(i);
    if (!sql.includes(token)) return;
    params.push(value);
    sql = sql.split(token).join(`$${params.length}`);
  });

  const columns: Col[] = grouped
    ? [{ key: def.groupBy as string, label: resolved.columns[def.groupBy as string].label + (def.groupDate ? ` (by ${def.groupDate})` : ''), expr: groupExpr, type: def.groupDate ? 'text' : resolved.columns[def.groupBy as string].type },
       { key: '__value', label: aggLabel, expr: aggExpr, type: 'number' }]
    : chosen.map((c) => ({ key: c, label: resolved.columns[c].label, expr: resolved.columns[c].expr, type: resolved.columns[c].type }));
  return { sql, params, columns, runtimeFilters };
}
