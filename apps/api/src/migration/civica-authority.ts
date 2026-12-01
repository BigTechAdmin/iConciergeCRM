/* =============================================================================
 * civica-authority.ts: the Civica Authority migration kit (CRM-14).
 *
 * The tender asks for "as much current and historical CRM and NAR data as
 * possible from the existing system". The product already had the loaders that
 * receive that data (Customers, Property Ownership & Roles, Service Request
 * History, Service Request Notes), each with a dry run, per-row errors, re-run
 * by natural key and revert. What a council moving off Authority did not have
 * was the bridge: a stated extract to ask their Authority administrator for, the
 * mapping from that extract onto those loaders, the matching of names to
 * properties, the de-duplication Authority's Name and Address Register always
 * needs, and a reconciliation that proves nothing was lost on the way.
 *
 * This file is the PURE half: the extract specification, the anonymised sample
 * and the transformation. It touches no database, so the same function is what
 * the trial load previews, what the cutover loads and what the test drives.
 * civica-authority.service.ts is the half that loads and reconciles.
 *
 * ---- WHAT THE EXTRACT IS, AND WHAT IT IS NOT --------------------------------
 * Civica does not publish Authority's table structures, and this product has
 * never been given a real extract. So the layout below is OURS: the columns a
 * council's Authority administrator is asked to produce, named after the
 * concepts Authority uses (the Name and Address Register, the name number, name
 * to property associations, CRM requests, actions and notes). Every column name
 * can be renamed at load time with a column map, because the first real extract
 * will differ in its spelling; what it cannot differ in is its meaning, and the
 * specification says what each column means.
 *
 * ---- THE RULES THE TRANSFORMATION APPLIES ----------------------------------
 *   Names        one customer per surviving name number, kept as the legacy
 *                reference NAR:<number>, so a re-run updates instead of
 *                duplicating and anyone can find the Authority record again.
 *   Merges       a name Authority already merged (MERGED_INTO) goes to its
 *                target. Two names that are the same type, the same name once
 *                normalised, and the same current postal address or email are
 *                merged into the lower number. The same name at a different
 *                address is NOT merged: it is listed as a possible duplicate
 *                for an officer, because two John Smiths in one shire are
 *                common and merging them is not reversible by a re-run.
 *   Properties   matched by property number, then by assessment number, then
 *                by address against the property register. An association
 *                whose property cannot be found is not guessed: it is listed.
 *   Statuses     mapped by a table the council can override; an Authority
 *                status the table does not know stops that request with the
 *                status named, rather than loading it as something it was not.
 *   Actions      become notes on the request, each saying it was an Authority
 *                action, who it was for, when it was due and when it was done.
 *   Privacy      notes are staff-only unless the extract marks them EXTERNAL,
 *                as the notes loader already insists.
 * ===========================================================================*/
import { parseDelimited } from './csv';

export const SOURCE_SYSTEM = 'Civica Authority';
export const LEGACY_PREFIX = 'NAR:';

export type ExtractColumn = { name: string; required?: boolean; means: string };
export type ExtractFile = { key: AuthorityFileKey; file: string; title: string; oneRowPer: string; columns: ExtractColumn[] };
export type AuthorityFileKey = 'names' | 'addresses' | 'contacts' | 'associations' | 'requests' | 'actions' | 'notes';

/** The extract a council asks its Authority administrator for. */
export const EXTRACT_SPEC: ExtractFile[] = [
  {
    key: 'names', file: 'NAR_NAME.csv', title: 'Names (Name and Address Register)', oneRowPer: 'name number',
    columns: [
      { name: 'NAR_NO', required: true, means: 'The Authority name number. Unique in the file. Kept as the legacy reference NAR:<number>.' },
      { name: 'NAME_TYPE', required: true, means: 'P for a person, C for a company, O for any other organisation (trust, association, government body).' },
      { name: 'TITLE', means: 'Mr, Mrs, Ms, Dr and so on. Persons only.' },
      { name: 'GIVEN_NAMES', means: 'All given names, first one first. Persons only.' },
      { name: 'SURNAME', means: 'Family name. Required for a person.' },
      { name: 'COMPANY_NAME', means: 'The registered name. Required for a company or organisation.' },
      { name: 'ABN', means: 'For a company or organisation, where Authority holds one.' },
      { name: 'STATUS', means: 'A active, I inactive, D deceased. Every status is loaded; the reconciliation counts each.' },
      { name: 'MERGED_INTO', means: 'Where Authority has already merged this name into another, the surviving name number. Blank otherwise.' },
      { name: 'DATE_CREATED', means: 'When the name was created in Authority (DD/MM/YYYY). For the reconciliation only.' },
    ],
  },
  {
    key: 'addresses', file: 'NAR_ADDRESS.csv', title: 'Addresses of names', oneRowPer: 'address of a name',
    columns: [
      { name: 'NAR_NO', required: true, means: 'The name the address belongs to.' },
      { name: 'ADDRESS_TYPE', required: true, means: 'POSTAL or RESIDENTIAL. The current POSTAL address is the postal address loaded; a current RESIDENTIAL one is used when there is no postal one.' },
      { name: 'LINE1', required: true, means: 'First address line (street address or PO Box).' },
      { name: 'LINE2', means: 'Second address line.' },
      { name: 'LOCALITY', means: 'Suburb or town.' },
      { name: 'STATE', means: 'NSW, VIC and so on.' },
      { name: 'POSTCODE', means: 'Four digits.' },
      { name: 'IS_CURRENT', means: 'Y for the address in use today. Blank is read as Y.' },
    ],
  },
  {
    key: 'contacts', file: 'NAR_CONTACT.csv', title: 'Contact details of names', oneRowPer: 'contact detail',
    columns: [
      { name: 'NAR_NO', required: true, means: 'The name the detail belongs to.' },
      { name: 'CONTACT_TYPE', required: true, means: 'EMAIL, MOBILE or PHONE. Others (FAX, WEB) are counted and not loaded.' },
      { name: 'VALUE', required: true, means: 'The address or number.' },
      { name: 'IS_PREFERRED', means: 'Y for the one to use where a name has several of a type.' },
    ],
  },
  {
    key: 'associations', file: 'NAR_PROPERTY.csv', title: 'Name to property associations', oneRowPer: 'name on a property in a role',
    columns: [
      { name: 'NAR_NO', required: true, means: 'The name number of the person or organisation on the property.' },
      { name: 'PROPERTY_NO', means: 'The Authority property number. Matched first, against the property register.' },
      { name: 'ASSESSMENT_NO', means: 'The rate assessment number. Matched second.' },
      { name: 'PROPERTY_ADDRESS', means: 'The property address as Authority formats it. Matched last, against the register\'s addresses.' },
      { name: 'ROLE', required: true, means: 'OWN owner, RPY ratepayer, OCC occupier, AGT agent, TEN tenant.' },
      { name: 'SHARE', means: 'Ownership share: 0.5, 50 or 1/2 all mean a half. Blank is a whole.' },
      { name: 'START_DATE', means: 'When the association began (DD/MM/YYYY).' },
      { name: 'END_DATE', means: 'When it ended. Blank for a current association. Ended associations are loaded as history.' },
    ],
  },
  {
    key: 'requests', file: 'CRM_REQUEST.csv', title: 'Customer requests', oneRowPer: 'request',
    columns: [
      { name: 'REQUEST_NO', required: true, means: 'The Authority request number. Kept as the request reference, because it is on the letters the council sent.' },
      { name: 'REQUEST_TYPE', required: true, means: 'The Authority request type code or name. Mapped onto this council\'s request types.' },
      { name: 'STATUS', required: true, means: 'The Authority status code. Mapped by the status table.' },
      { name: 'PRIORITY', means: '1 urgent, 2 high, 3 normal, 4 low. Blank is normal.' },
      { name: 'DATE_RECEIVED', required: true, means: 'When the request was received (DD/MM/YYYY).' },
      { name: 'DATE_DUE', means: 'When it was due.' },
      { name: 'DATE_COMPLETED', means: 'When it was completed or closed. Required where the status is a closed one.' },
      { name: 'NAR_NO', means: 'The name of the person who made the request. Blank for a request the council raised itself.' },
      { name: 'PROPERTY_NO', means: 'The property the request is about, where it is one. Matched as for associations.' },
      { name: 'LOCATION', means: 'The place in words, where it is not a property.' },
      { name: 'DESCRIPTION', means: 'What was asked for.' },
      { name: 'OFFICER', means: 'The responsible officer\'s name. Kept as text.' },
      { name: 'DEPARTMENT', means: 'The Authority department. Kept on the request\'s notes.' },
    ],
  },
  {
    key: 'actions', file: 'CRM_ACTION.csv', title: 'Request actions', oneRowPer: 'action on a request',
    columns: [
      { name: 'REQUEST_NO', required: true, means: 'The request.' },
      { name: 'ACTION_SEQ', means: 'The order of the action on the request.' },
      { name: 'ACTION_TYPE', required: true, means: 'What the action was (INSPECT, REPAIR, REPLY and so on).' },
      { name: 'ACTION_DATE', required: true, means: 'When the action was created (DD/MM/YYYY).' },
      { name: 'OFFICER', means: 'Who it was assigned to.' },
      { name: 'DUE_DATE', means: 'When it was due.' },
      { name: 'COMPLETED_DATE', means: 'When it was done. Blank for an action still open at cutover.' },
      { name: 'ACTION_NOTE', means: 'What was recorded against it.' },
    ],
  },
  {
    key: 'notes', file: 'CRM_NOTE.csv', title: 'Request notes', oneRowPer: 'note on a request',
    columns: [
      { name: 'REQUEST_NO', required: true, means: 'The request.' },
      { name: 'NOTE_DATE', required: true, means: 'When the note was made (DD/MM/YYYY).' },
      { name: 'AUTHOR', means: 'Who wrote it. Kept as text.' },
      { name: 'NOTE_TEXT', required: true, means: 'The text of the note, as written.' },
      { name: 'EXTERNAL', means: 'Y only where the person who made the request was shown the note. Blank is staff-only.' },
    ],
  },
];

/** Authority status codes this kit knows, and what each becomes here. A council
 *  overrides or adds to it with `statusMap`. */
export const DEFAULT_STATUS_MAP: Record<string, string> = {
  O: 'received', OPEN: 'received', NEW: 'received', REC: 'received',
  I: 'investigation', INPROG: 'investigation', IP: 'investigation', ALLOC: 'investigation', INV: 'investigation',
  A: 'actioned', ACT: 'actioned', ACTION: 'actioned',
  W: 'awaiting_customer', WAIT: 'awaiting_customer',
  H: 'on_hold', HOLD: 'on_hold',
  REF: 'referred_elsewhere',
  C: 'closed', COMP: 'closed', COMPLETED: 'closed', CLOSED: 'closed', CL: 'closed',
  F: 'finalised', FIN: 'finalised',
  X: 'closed', CANC: 'closed', CANCELLED: 'closed',
};
const CANCELLED = new Set(['X', 'CANC', 'CANCELLED']);

export const ROLE_MAP: Record<string, string> = {
  OWN: 'owner', OWNER: 'owner', RPY: 'ratepayer', RATEPAYER: 'ratepayer', OCC: 'occupier', OCCUPIER: 'occupier',
  AGT: 'agent', AGENT: 'agent', TEN: 'tenant', TENANT: 'tenant',
};
const PRIORITY_MAP: Record<string, string> = { '1': 'urgent', '2': 'high', '3': 'normal', '4': 'low', U: 'urgent', H: 'high', N: 'normal', L: 'low' };

/* ---------------------------------------------------------------------------
 * The anonymised sample extract. Every name, address and contact detail is
 * invented. The properties are the demonstration council's own register, so
 * the sample loads end to end against the shipped demonstration data and
 * exercises each matching rule: by number, by assessment, by address, and one
 * property that is not on the register at all.
 * ------------------------------------------------------------------------- */
const rowsToCsv = (header: string[], rows: string[][]) =>
  [header, ...rows].map((r) => r.map((v) => (/["\n\r,]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v)).join(',')).join('\r\n') + '\r\n';
const cols = (k: AuthorityFileKey) => EXTRACT_SPEC.find((f) => f.key === k)!.columns.map((c) => c.name);

export const SAMPLE: Record<AuthorityFileKey, string> = {
  names: rowsToCsv(cols('names'), [
    ['10001', 'P', 'Ms', 'Harriet Jane', 'Okonkwo-Bell', '', '', 'A', '', '14/03/2004'],
    ['10002', 'P', 'Mr', 'Desmond', 'Faulkner', '', '', 'A', '', '02/07/2009'],
    ['10003', 'P', 'Mr', 'Desmond', 'FAULKNER', '', '', 'A', '', '19/11/2016'],
    ['10004', 'C', '', '', '', 'Wattlebrook Holdings Pty Ltd', '51 824 753 556', 'A', '', '05/05/2011'],
    ['10005', 'P', 'Mrs', 'Priya', 'Ramaswamy', '', '', 'A', '', '21/01/2013'],
    ['10006', 'P', 'Mrs', 'Priya', 'Ramaswamy', '', '', 'I', '10005', '30/06/2018'],
    ['10007', 'P', 'Dr', 'Tomasz', 'Wierzbicki', '', '', 'A', '', '11/09/2015'],
    ['10008', 'P', 'Mr', 'Tomasz', 'Wierzbicki', '', '', 'A', '', '03/02/2020'],
    ['10009', 'O', '', '', '', 'Northside Netball Association Inc', '', 'A', '', '27/08/2012'],
    ['10010', 'P', 'Ms', 'Aroha', 'Ngata', '', '', 'D', '', '15/04/2001'],
  ]),
  addresses: rowsToCsv(cols('addresses'), [
    ['10001', 'POSTAL', 'PO Box 4417', '', 'Armidale', 'NSW', '2350', 'Y'],
    ['10002', 'RESIDENTIAL', '47 Kentucky Street', '', 'Armidale', 'NSW', '2350', 'Y'],
    ['10003', 'POSTAL', '47 Kentucky St', '', 'ARMIDALE', 'NSW', '2350', 'Y'],
    ['10004', 'POSTAL', 'Level 3, 88 Marsden Street', '', 'Parramatta', 'NSW', '2150', 'Y'],
    ['10005', 'POSTAL', '9 Poplar Avenue', '', 'Elizabeth Hills', 'NSW', '2171', 'Y'],
    ['10006', 'POSTAL', '9 Poplar Avenue', '', 'Elizabeth Hills', 'NSW', '2171', 'N'],
    ['10007', 'POSTAL', '2 Worth Street', '', 'Chullora', 'NSW', '2190', 'Y'],
    ['10008', 'POSTAL', '61 Railway Parade', '', 'Granville', 'NSW', '2142', 'Y'],
    ['10009', 'POSTAL', 'PO Box 220', '', 'Camden', 'NSW', '2570', 'Y'],
    ['10010', 'POSTAL', '135 Rusden Street', '', 'Armidale', 'NSW', '2350', 'Y'],
  ]),
  contacts: rowsToCsv(cols('contacts'), [
    ['10001', 'EMAIL', 'h.okonkwobell@example.com', 'Y'],
    ['10001', 'MOBILE', '0412 555 101', 'Y'],
    ['10002', 'PHONE', '02 6772 5550', 'Y'],
    ['10003', 'EMAIL', 'des.faulkner@example.net', 'Y'],
    ['10004', 'EMAIL', 'accounts@wattlebrook.example.com', 'Y'],
    ['10004', 'FAX', '02 9635 5559', ''],
    ['10005', 'MOBILE', '0433 555 772', 'Y'],
    ['10007', 'EMAIL', 't.wierzbicki@example.org', 'Y'],
    ['10009', 'EMAIL', 'secretary@northsidenetball.example.org', 'Y'],
  ]),
  associations: rowsToCsv(cols('associations'), [
    ['10001', 'P100001', '', '158 Beardy Street, Armidale', 'OWN', '', '01/02/2004', ''],
    ['10001', 'P100001', '', '158 Beardy Street, Armidale', 'RPY', '', '01/02/2004', ''],
    ['10002', 'P100002', '', '47 Kentucky Street, Armidale', 'OWN', '0.5', '15/06/2009', ''],
    ['10003', 'P100002', '', '47 Kentucky Street, Armidale', 'OWN', '50', '15/06/2009', ''],
    ['10004', 'P100006', '', '40 John Street, Camden', 'OWN', '', '05/05/2011', ''],
    ['10004', 'P100007', '', 'Liverpool Road, Chullora', 'OWN', '', '05/05/2011', ''],
    ['10005', '', '', '9 Poplar Avenue, Elizabeth Hills', 'OWN', '', '21/01/2013', ''],
    ['10006', '', '', '9 Poplar Avenue, Elizabeth Hills', 'RPY', '', '21/01/2013', ''],
    ['10007', 'A-0008', '', '2 Worth Street, Chullora', 'OCC', '', '11/09/2015', ''],
    ['10008', 'A-9999', '', '17 Nowhere Lane, Faketown', 'OWN', '', '03/02/2020', ''],
    ['10010', 'P100003', '', '135 Rusden Street, Armidale', 'OWN', '', '15/04/2001', '30/09/2021'],
  ]),
  requests: rowsToCsv(cols('requests'), [
    ['CR-2019-00412', 'RD-POTHOLE', 'COMP', '2', '12/03/2019', '19/03/2019', '18/03/2019', '10001', 'P100001', '', 'Pothole outside driveway, about 300mm across.', 'J Ellison', 'Roads', ],
    ['CR-2021-01877', 'WASTE-MISSED', 'C', '3', '04/08/2021', '05/08/2021', '05/08/2021', '10003', 'P100002', '', 'Red bin missed on collection day.', 'K Duong', 'Waste', ],
    ['CR-2022-02210', 'TREE-PRUNE', 'CANC', '4', '10/10/2022', '31/10/2022', '14/10/2022', '10006', '', '9 Poplar Avenue, Elizabeth Hills', 'Street tree overhanging footpath. Customer withdrew request.', 'M Thorpe', 'Parks', ],
    ['CR-2024-03961', 'RD-POTHOLE', 'INPROG', '1', '22/05/2024', '29/05/2024', '', '10007', '', 'Worth St near the roundabout', 'Deep pothole, car tyre damaged. Possible claim.', 'J Ellison', 'Roads', ],
    ['CR-2025-04402', 'WASTE-MISSED', 'O', '3', '30/09/2025', '02/10/2025', '', '10009', 'P100006', '', 'Recycling bin not emptied at the netball courts.', '', 'Waste', ],
    ['CR-2025-04517', 'GRAFFITI', 'ZZ', '3', '14/10/2025', '21/10/2025', '', '', '', 'Bus shelter, Rusden St', 'Graffiti on the bus shelter.', 'M Thorpe', 'Parks', ],
  ]),
  actions: rowsToCsv(cols('actions'), [
    ['CR-2019-00412', '1', 'INSPECT', '12/03/2019', 'J Ellison', '14/03/2019', '13/03/2019', 'Inspected. Cold patch applied.'],
    ['CR-2019-00412', '2', 'REPAIR', '13/03/2019', 'Roads crew 2', '19/03/2019', '18/03/2019', 'Permanent repair done.'],
    ['CR-2024-03961', '1', 'INSPECT', '22/05/2024', 'J Ellison', '23/05/2024', '23/05/2024', 'Inspected; repair scheduled.'],
    ['CR-2024-03961', '2', 'REPAIR', '23/05/2024', 'Roads crew 1', '29/05/2024', '', ''],
  ]),
  notes: rowsToCsv(cols('notes'), [
    ['CR-2019-00412', '18/03/2019', 'J Ellison', 'Repair completed and the customer told by phone.', 'Y'],
    ['CR-2021-01877', '05/08/2021', 'K Duong', 'Truck returned and collected the bin.', 'Y'],
    ['CR-2024-03961', '22/05/2024', 'Customer service', 'Customer mentioned a possible claim for the tyre. Referred to insurance officer.', ''],
    ['CR-2024-03961', '24/05/2024', 'J Ellison', 'Insurance officer has the file.', 'N'],
  ]),
};

/** The request-type map that goes with the sample: Authority's codes on the
 *  left, this council's on the right. A real council writes its own; GRAFFITI
 *  is left out on purpose, to show that a type already spelled the same way
 *  needs no entry. */
export const SAMPLE_TYPE_MAP: Record<string, string> = { 'RD-POTHOLE': 'POTHOLE', 'WASTE-MISSED': 'MISSED_BIN', 'TREE-PRUNE': 'TREE_MAINT' };

/* ---------------------------------------------------------------------------
 * Reading the extract
 * ------------------------------------------------------------------------- */
export type AuthorityFiles = Partial<Record<AuthorityFileKey, string>>;
type Row = Record<string, string>;

/** One file into rows keyed by OUR column names, after an optional rename. */
export function readExtract(text: string | undefined, columnMap: Record<string, string> = {}): { rows: Row[]; headers: string[] } {
  if (!text || !String(text).trim()) return { rows: [], headers: [] };
  const p = parseDelimited(String(text));
  const rename = Object.fromEntries(Object.entries(columnMap || {}).map(([from, to]) => [String(from).trim().toUpperCase(), String(to).trim().toUpperCase()]));
  const headers = p.headers.map((h) => { const u = h.trim().toUpperCase(); return rename[u] || u; });
  const rows = p.rows.map((r) => Object.fromEntries(headers.map((h, i) => [h, String(r[i] ?? '').trim()])));
  return { rows, headers };
}

/* ---------------------------------------------------------------------------
 * Normalising, for matching only. What is LOADED is always the original text.
 * ------------------------------------------------------------------------- */
const STREET_WORDS: Record<string, string> = {
  STREET: 'ST', ST: 'ST', ROAD: 'RD', RD: 'RD', AVENUE: 'AVE', AVE: 'AVE', AV: 'AVE', DRIVE: 'DR', DR: 'DR',
  PLACE: 'PL', PL: 'PL', COURT: 'CT', CT: 'CT', CRESCENT: 'CRES', CRES: 'CRES', PARADE: 'PDE', PDE: 'PDE',
  LANE: 'LANE', LN: 'LANE', HIGHWAY: 'HWY', HWY: 'HWY', TERRACE: 'TCE', TCE: 'TCE', CLOSE: 'CL', CL: 'CL',
  BOULEVARD: 'BVD', BVD: 'BVD', WAY: 'WAY', CIRCUIT: 'CCT', CCT: 'CCT', GROVE: 'GR', GR: 'GR',
};
export function normAddress(a: string): string {
  return String(a || '').toUpperCase().replace(/[.,/#]/g, ' ').replace(/\b(NSW|VIC|QLD|SA|WA|TAS|NT|ACT)\b/g, ' ')
    .replace(/\b\d{4}\b$/, ' ').split(/\s+/).filter(Boolean).map((w) => STREET_WORDS[w] || w).join(' ');
}
export function normName(s: string): string {
  return String(s || '').toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').replace(/\b(PTY|LTD|LIMITED|INC|INCORPORATED|THE)\b/g, ' ').split(/\s+/).filter(Boolean).join(' ');
}
const yes = (v: string) => /^(Y|YES|TRUE|1)$/i.test(String(v || '').trim());
const blankOrYes = (v: string) => !String(v || '').trim() || yes(v);

export type PropertyRef = { propertyNumber: string; assessmentNumber: string | null; address: string | null };
export type MatchedProperty = { propertyNumber: string; how: 'property number' | 'assessment number' | 'address' };

export function propertyMatcher(register: PropertyRef[]) {
  const byNo = new Map<string, string>(), byAss = new Map<string, string>(), byAddr = new Map<string, string[]>();
  for (const p of register) {
    byNo.set(p.propertyNumber.trim().toUpperCase(), p.propertyNumber);
    if (p.assessmentNumber) byAss.set(p.assessmentNumber.trim().toUpperCase(), p.propertyNumber);
    if (p.address) { const k = normAddress(p.address); byAddr.set(k, [...(byAddr.get(k) || []), p.propertyNumber]); }
  }
  return (no: string, ass: string, addr: string): MatchedProperty | null => {
    const n = String(no || '').trim().toUpperCase();
    if (n && byNo.has(n)) return { propertyNumber: byNo.get(n)!, how: 'property number' };
    const a = String(ass || '').trim().toUpperCase();
    if (a && byAss.has(a)) return { propertyNumber: byAss.get(a)!, how: 'assessment number' };
    if (String(addr || '').trim()) {
      const hit = byAddr.get(normAddress(addr));
      // Two properties at one normalised address (a strata block keyed without
      // its unit) is not a match: it is a guess, and a guess puts an owner on
      // somebody else's lot.
      if (hit && hit.length === 1) return { propertyNumber: hit[0], how: 'address' };
    }
    return null;
  };
}

/* ---------------------------------------------------------------------------
 * The transformation
 * ------------------------------------------------------------------------- */
export type TransformOptions = {
  statusMap?: Record<string, string>;
  typeMap?: Record<string, string>;
  columnMaps?: Partial<Record<AuthorityFileKey, Record<string, string>>>;
};
export type Exclusion = { file: AuthorityFileKey; key: string; reason: string };

export type Transformed = {
  /** Rows for the existing loaders, keyed by their field codes. */
  customer: Row[]; ownership: Row[]; requests: Row[]; request_notes: Row[];
  source: Record<AuthorityFileKey, number>;
  merges: Array<{ from: string; into: string; why: string }>;
  possibleDuplicates: Array<{ names: string[]; why: string }>;
  propertyMatches: Record<string, number>;
  excluded: Exclusion[];
  notLoadedContacts: number;
  inactiveNames: number;
  deceasedNames: number;
  collapsedAssociations: number;
  missingColumns: Array<{ file: string; column: string }>;
  statusUsed: Record<string, string>;
};

export function transform(files: AuthorityFiles, register: PropertyRef[], o: TransformOptions = {}): Transformed {
  const read = (k: AuthorityFileKey) => readExtract(files[k], o.columnMaps?.[k]);
  const f = Object.fromEntries((['names', 'addresses', 'contacts', 'associations', 'requests', 'actions', 'notes'] as AuthorityFileKey[]).map((k) => [k, read(k)])) as Record<AuthorityFileKey, { rows: Row[]; headers: string[] }>;
  const missingColumns: Array<{ file: string; column: string }> = [];
  for (const spec of EXTRACT_SPEC) {
    if (!f[spec.key].rows.length) continue;
    for (const c of spec.columns) if (c.required && !f[spec.key].headers.includes(c.name)) missingColumns.push({ file: spec.file, column: c.name });
  }
  const excluded: Exclusion[] = [];
  const statusMap: Record<string, string> = { ...DEFAULT_STATUS_MAP, ...Object.fromEntries(Object.entries(o.statusMap || {}).map(([k, v]) => [k.trim().toUpperCase(), String(v).trim()])) };
  const typeMap: Record<string, string> = Object.fromEntries(Object.entries(o.typeMap || {}).map(([k, v]) => [k.trim().toUpperCase(), String(v).trim()]));
  const match = propertyMatcher(register);

  // ---- names -----------------------------------------------------------
  type Name = { no: string; type: string; row: Row; display: string; postal: Row | null; email: string; mobile: string; phone: string };
  const names = new Map<string, Name>();
  for (const r of f.names.rows) {
    const no = r.NAR_NO;
    if (!no) { excluded.push({ file: 'names', key: '(blank)', reason: 'A name with no NAR_NO cannot be identified, so it was not loaded.' }); continue; }
    if (names.has(no)) { excluded.push({ file: 'names', key: no, reason: 'The same NAR_NO appears twice in NAR_NAME.csv; the second row was not loaded.' }); continue; }
    const type = (r.NAME_TYPE || 'P').toUpperCase();
    const display = type === 'P' ? [r.GIVEN_NAMES, r.SURNAME].filter(Boolean).join(' ') : r.COMPANY_NAME;
    if (!display) { excluded.push({ file: 'names', key: no, reason: type === 'P' ? 'A person with no given name or surname.' : 'A company or organisation with no name.' }); continue; }
    names.set(no, { no, type, row: r, display, postal: null, email: '', mobile: '', phone: '' });
  }
  const pick = (cur: Row | null, cand: Row) => {
    if (!blankOrYes(cand.IS_CURRENT)) return cur;
    if (!cur) return cand;
    if (cur.ADDRESS_TYPE?.toUpperCase() !== 'POSTAL' && cand.ADDRESS_TYPE?.toUpperCase() === 'POSTAL') return cand;
    return cur;
  };
  for (const a of f.addresses.rows) { const n = names.get(a.NAR_NO); if (n) n.postal = pick(n.postal, a); else excluded.push({ file: 'addresses', key: a.NAR_NO || '(blank)', reason: 'An address for a name that is not in NAR_NAME.csv.' }); }
  let notLoadedContacts = 0;
  for (const c of f.contacts.rows) {
    const n = names.get(c.NAR_NO);
    if (!n) { excluded.push({ file: 'contacts', key: c.NAR_NO || '(blank)', reason: 'A contact detail for a name that is not in NAR_NAME.csv.' }); continue; }
    const t = (c.CONTACT_TYPE || '').toUpperCase(); const v = c.VALUE;
    const slot = t === 'EMAIL' ? 'email' : t === 'MOBILE' ? 'mobile' : t === 'PHONE' ? 'phone' : null;
    if (!slot || !v) { notLoadedContacts++; continue; }
    if (!n[slot] || yes(c.IS_PREFERRED)) (n as any)[slot] = v;
  }

  // ---- merges ----------------------------------------------------------
  const into = new Map<string, string>();   // from -> surviving
  const merges: Transformed['merges'] = [];
  for (const n of names.values()) {
    const target = n.row.MERGED_INTO;
    if (target && target !== n.no) {
      if (names.has(target)) { into.set(n.no, target); merges.push({ from: n.no, into: target, why: 'Merged in Authority (MERGED_INTO).' }); }
      else excluded.push({ file: 'names', key: n.no, reason: `MERGED_INTO names ${target}, which is not in NAR_NAME.csv, so the merge could not be followed and the name was not loaded.` });
    }
  }
  const resolve = (no: string): string => { let x = no; const seen = new Set<string>(); while (into.has(x) && !seen.has(x)) { seen.add(x); x = into.get(x)!; } return x; };
  const keyOf = (n: Name) => `${n.type === 'P' ? 'P' : 'O'}|${normName(n.display)}`;
  const groups = new Map<string, Name[]>();
  for (const n of names.values()) { if (into.has(n.no)) continue; const k = keyOf(n); groups.set(k, [...(groups.get(k) || []), n]); }
  const possibleDuplicates: Transformed['possibleDuplicates'] = [];
  const addrKey = (n: Name) => (n.postal ? normAddress([n.postal.LINE1, n.postal.LINE2, n.postal.LOCALITY].filter(Boolean).join(' ')) : '');
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    g.sort((a, b) => a.no.localeCompare(b.no, 'en', { numeric: true }));
    const clusters: Name[][] = [];
    for (const n of g) {
      const c = clusters.find((cl) => cl.some((m) => (addrKey(m) && addrKey(m) === addrKey(n)) || (m.email && n.email && m.email.toLowerCase() === n.email.toLowerCase())));
      if (c) c.push(n); else clusters.push([n]);
    }
    for (const cl of clusters) {
      const keep = cl[0];
      for (const d of cl.slice(1)) {
        into.set(d.no, keep.no);
        merges.push({ from: d.no, into: keep.no, why: 'Same name, type and current postal address or email.' });
        for (const slot of ['email', 'mobile', 'phone'] as const) if (!keep[slot] && d[slot]) keep[slot] = d[slot];
      }
    }
    if (clusters.length > 1) possibleDuplicates.push({ names: clusters.map((c) => c[0].no), why: `Same name (${g[0].display}) at different addresses. Not merged: an officer should decide.` });
  }

  const customer: Row[] = [];
  let inactiveNames = 0, deceasedNames = 0;
  for (const n of names.values()) {
    if (into.has(n.no)) continue;
    const st = (n.row.STATUS || 'A').toUpperCase();
    if (st === 'I') inactiveNames++; if (st === 'D') deceasedNames++;
    const p = n.postal;
    customer.push({
      legacyRef: LEGACY_PREFIX + n.no,
      kind: n.type === 'P' ? 'person' : 'organisation',
      title: n.type === 'P' ? n.row.TITLE || '' : '',
      firstName: n.type === 'P' ? (n.row.GIVEN_NAMES || '').split(/\s+/)[0] || '' : '',
      middleNames: n.type === 'P' ? (n.row.GIVEN_NAMES || '').split(/\s+/).slice(1).join(' ') : '',
      lastName: n.type === 'P' ? n.row.SURNAME || '' : '',
      businessName: n.type === 'P' ? '' : n.row.COMPANY_NAME || '',
      fullName: n.display,
      abn: n.type === 'P' ? '' : n.row.ABN || '',
      email: n.email, mobile: n.mobile, phone: n.phone,
      postalLine1: p?.LINE1 || '', postalLine2: p?.LINE2 || '', postalSuburb: p?.LOCALITY || '', postalState: p?.STATE || '', postalPostcode: p?.POSTCODE || '',
    });
  }

  // ---- associations ------------------------------------------------------
  const propertyMatches: Record<string, number> = { 'property number': 0, 'assessment number': 0, address: 0, 'not found': 0 };
  const ownership: Row[] = [];
  const seenLink = new Set<string>();
  let collapsedAssociations = 0;
  for (const a of f.associations.rows) {
    const key = `${a.NAR_NO} ${a.PROPERTY_NO || a.ASSESSMENT_NO || a.PROPERTY_ADDRESS} ${a.ROLE}`;
    if (!names.has(a.NAR_NO)) { excluded.push({ file: 'associations', key, reason: 'The name is not in NAR_NAME.csv.' }); continue; }
    const survivor = resolve(a.NAR_NO);
    if (!customer.some((c) => c.legacyRef === LEGACY_PREFIX + survivor)) { excluded.push({ file: 'associations', key, reason: 'The name was not loaded (see the names exclusions).' }); continue; }
    const role = ROLE_MAP[(a.ROLE || '').toUpperCase()];
    if (!role) { excluded.push({ file: 'associations', key, reason: `ROLE ${a.ROLE || '(blank)'} is not one this kit knows (OWN, RPY, OCC, AGT, TEN).` }); continue; }
    const m = match(a.PROPERTY_NO, a.ASSESSMENT_NO, a.PROPERTY_ADDRESS);
    if (!m) { propertyMatches['not found']++; excluded.push({ file: 'associations', key, reason: 'No property on the register has this property number, assessment number or address. Load or correct the property, then run the kit again.' }); continue; }
    propertyMatches[m.how]++;
    const link = `${survivor}|${m.propertyNumber}|${role}`;
    if (seenLink.has(link)) { collapsedAssociations++; continue; }
    seenLink.add(link);
    ownership.push({
      propertyNumber: m.propertyNumber, customerLegacyRef: LEGACY_PREFIX + survivor, role,
      ownershipShare: role === 'owner' ? a.SHARE || '' : '', startDate: a.START_DATE || '', endDate: a.END_DATE || '',
    });
  }

  // ---- requests ------------------------------------------------------------
  const requests: Row[] = [];
  const statusUsed: Record<string, string> = {};
  const loadedRequests = new Set<string>();
  for (const r of f.requests.rows) {
    const ref = r.REQUEST_NO;
    if (!ref) { excluded.push({ file: 'requests', key: '(blank)', reason: 'A request with no REQUEST_NO.' }); continue; }
    if (loadedRequests.has(ref)) { excluded.push({ file: 'requests', key: ref, reason: 'The same REQUEST_NO appears twice; the second row was not loaded.' }); continue; }
    const st = (r.STATUS || '').toUpperCase();
    const mapped = statusMap[st];
    if (!mapped) { excluded.push({ file: 'requests', key: ref, reason: `Authority status ${r.STATUS || '(blank)'} is not in the status table. Add it to the status map and run the kit again.` }); continue; }
    statusUsed[st] = mapped;
    const prop = r.PROPERTY_NO ? match(r.PROPERTY_NO, '', '') : null;
    const who = r.NAR_NO ? resolve(r.NAR_NO) : '';
    const whoLoaded = who && customer.some((c) => c.legacyRef === LEGACY_PREFIX + who);
    const type = typeMap[(r.REQUEST_TYPE || '').toUpperCase()] || r.REQUEST_TYPE;
    const extra = [
      r.DEPARTMENT ? `Authority department: ${r.DEPARTMENT}.` : '',
      CANCELLED.has(st) ? 'Cancelled in Authority.' : '',
      r.PROPERTY_NO && !prop ? `Authority property ${r.PROPERTY_NO} is not on the register.` : '',
      r.NAR_NO && !whoLoaded ? `Authority name ${r.NAR_NO} was not loaded.` : '',
    ].filter(Boolean).join(' ');
    requests.push({
      referenceNumber: ref, requestType: type, status: mapped,
      priority: PRIORITY_MAP[(r.PRIORITY || '').toUpperCase()] || '',
      receivedDate: r.DATE_RECEIVED || '', dueDate: r.DATE_DUE || '', finalisedDate: r.DATE_COMPLETED || '',
      customerLegacyRef: whoLoaded ? LEGACY_PREFIX + who : '',
      propertyNumber: prop ? prop.propertyNumber : '',
      locationText: r.LOCATION || (r.PROPERTY_NO && !prop ? r.PROPERTY_NO : ''),
      description: r.DESCRIPTION || '',
      lodgedBy: whoLoaded ? 'customer' : 'staff',
      officerName: r.OFFICER || '',
      notes: extra,
      sourceSystem: SOURCE_SYSTEM,
    });
    loadedRequests.add(ref);
  }

  // ---- actions and notes -----------------------------------------------------
  const request_notes: Row[] = [];
  for (const a of f.actions.rows) {
    if (!loadedRequests.has(a.REQUEST_NO)) { excluded.push({ file: 'actions', key: `${a.REQUEST_NO} ${a.ACTION_SEQ}`, reason: 'The request it belongs to was not loaded.' }); continue; }
    const body = [
      `Authority action ${a.ACTION_SEQ ? a.ACTION_SEQ + ' ' : ''}${a.ACTION_TYPE || ''}`.trim() + (a.OFFICER ? `, for ${a.OFFICER}` : '') + '.',
      a.DUE_DATE ? `Due ${a.DUE_DATE}.` : '',
      a.COMPLETED_DATE ? `Completed ${a.COMPLETED_DATE}.` : 'Not completed at cutover.',
      a.ACTION_NOTE || '',
    ].filter(Boolean).join(' ');
    request_notes.push({ referenceNumber: a.REQUEST_NO, noteDate: a.ACTION_DATE, body, authorName: a.OFFICER || '', isVisibleToResident: 'N' });
  }
  for (const n of f.notes.rows) {
    if (!loadedRequests.has(n.REQUEST_NO)) { excluded.push({ file: 'notes', key: `${n.REQUEST_NO} ${n.NOTE_DATE}`, reason: 'The request it belongs to was not loaded.' }); continue; }
    if (!n.NOTE_TEXT) { excluded.push({ file: 'notes', key: `${n.REQUEST_NO} ${n.NOTE_DATE}`, reason: 'An empty note.' }); continue; }
    request_notes.push({ referenceNumber: n.REQUEST_NO, noteDate: n.NOTE_DATE, body: n.NOTE_TEXT, authorName: n.AUTHOR || '', isVisibleToResident: yes(n.EXTERNAL) ? 'Y' : 'N' });
  }

  return {
    customer, ownership, requests, request_notes,
    source: Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v.rows.length])) as Record<AuthorityFileKey, number>,
    merges, possibleDuplicates, propertyMatches, excluded, notLoadedContacts, inactiveNames, deceasedNames, collapsedAssociations,
    missingColumns, statusUsed,
  };
}
