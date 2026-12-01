/* =============================================================================
 * jurisdiction-profiles.ts: the state packs (the Market Leadership Requirements,
 * ML-10 to ML-15; build 13d).
 *
 * One council setting, its state (platform.council.jurisdiction), decides the
 * rules that differ between the states: the rating Act and the basis of value,
 * the state levy a council collects on its notice, the valuation file it
 * receives, the agency it refers unpaid fines to, the animal law its rangers
 * enforce, the records authority whose disposal schedules apply, and the
 * framework its annual statements follow.
 *
 * EVERY ENTRY IS MARKED "AWAITING PRACTITIONER CHECK" UNTIL A COUNCIL RECORDS
 * OTHERWISE. These are written from the published Acts and guidance as this
 * build understood them; law and levies change, and a rating notice or an
 * enforcement referral that names the wrong Act or the wrong agency is a
 * notice a ratepayer can dispute. So nothing here is presented as checked
 * until a rates, compliance or records practitioner at the council (or BTC's
 * own adviser) reads it against the law in force and records the check, area
 * by area, with their reference (property.jurisdiction_check, migration 0471).
 *
 * WHAT IS USED, AND WHERE
 *   levy.noticeName   the levy's line on the rate notice ("The ... included
 *                     above is $x"), when the levy is charged on the notice
 *   fines.agency      the default enforcement agency in Infringement Settings
 *   the rest          shown on Administration, State Rules, so a council can
 *                     see and check what the product assumes for its state
 * Amounts are never here: every rate, levy and fee is the council's own
 * configuration, entered and checked in the module it belongs to.
 * ===========================================================================*/

export type JurisdictionArea = 'rating' | 'levy' | 'valuation' | 'fines' | 'animals' | 'records' | 'statements';

export const AREAS: Array<{ key: JurisdictionArea; label: string; who: string }> = [
  { key: 'rating', label: 'Rating', who: 'the rates practitioner' },
  { key: 'levy', label: 'State levy on the rate notice', who: 'the rates practitioner' },
  { key: 'valuation', label: 'Valuation file', who: 'the rates practitioner' },
  { key: 'fines', label: 'Unpaid fines', who: 'the compliance practitioner' },
  { key: 'animals', label: 'Animal law', who: 'the compliance practitioner' },
  { key: 'records', label: 'Records authority', who: 'the records manager' },
  { key: 'statements', label: 'Annual statements', who: 'the finance practitioner' },
];

export type JurisdictionProfile = {
  state: string;
  name: string;
  hasCouncils: boolean;
  rating: { act: string; basis: string; notes: string };
  levy: { name: string | null; onNotice: boolean; noticeName: string | null; notes: string };
  valuation: { authority: string; file: string; notes: string };
  fines: { agency: string; notes: string };
  animals: { acts: string; registry: string; notes: string };
  records: { authority: string; act: string; schedule: string };
  statements: { framework: string; notes: string };
};

export const PROFILES: Record<string, JurisdictionProfile> = {
  NSW: {
    state: 'NSW', name: 'New South Wales', hasCouncils: true,
    rating: { act: 'Local Government Act 1993 (NSW), Chapter 15', basis: 'Land value', notes: 'Ordinary rates by category (residential, farmland, mining, business) with optional subcategories, special rates, a base amount or minimum; the rate peg and any special variation set by IPART.' },
    levy: { name: null, onNotice: false, noticeName: null, notes: 'No state levy is collected on the council rate notice.' },
    valuation: { authority: 'NSW Valuer General', file: 'Valuer General land value supply file (supplementary and general valuation lists)', notes: 'General valuations are issued every three years; supplementary lists between them.' },
    fines: { agency: 'Revenue NSW', notes: 'Penalty notices issued under the Fines Act 1996 (NSW) are referred to Revenue NSW for enforcement.' },
    animals: { acts: 'Companion Animals Act 1998 (NSW)', registry: 'NSW Pet Registry', notes: 'Lifetime registration, microchipping, dangerous, menacing and restricted dog declarations, and the council annual return.' },
    records: { authority: 'State Records NSW (Museums of History NSW)', act: 'State Records Act 1998 (NSW)', schedule: 'Functional Retention and Disposal Authority: Local Government (FA450), with the general authorities that apply alongside it' },
    statements: { framework: 'Local Government Code of Accounting Practice and Financial Reporting', notes: 'General purpose financial statements, special purpose financial statements and special schedules, including Special Schedule 1 (permissible income).' },
  },
  VIC: {
    state: 'VIC', name: 'Victoria', hasCouncils: true,
    rating: { act: 'Local Government Act 1989 (Vic), Part 8 (rating provisions retained alongside the Local Government Act 2020)', basis: 'Capital improved value (site value or net annual value where the council still uses it)', notes: 'General rates, with differential rates and a municipal charge if declared; rates capped by the Minister under the Fair Go Rates system.' },
    levy: { name: 'Emergency Services and Volunteers Fund levy', onNotice: true, noticeName: 'Emergency Services and Volunteers Fund levy', notes: 'Collected by the council on the rate notice for the State (it replaced the Fire Services Property Levy).' },
    valuation: { authority: 'Valuer-General Victoria', file: 'Annual valuation return in the Valuer-General\'s valuation data format', notes: 'Valuations are annual; supplementary valuations through the year.' },
    fines: { agency: 'Fines Victoria', notes: 'Infringements are registered with Fines Victoria for enforcement under the Infringements Act 2006 (Vic).' },
    animals: { acts: 'Domestic Animals Act 1994 (Vic)', registry: 'The council\'s own register (annual registration)', notes: 'Annual registration by 10 April, the Domestic Animal Management Plan, and dangerous, menacing and restricted breed declarations.' },
    records: { authority: 'Public Record Office Victoria', act: 'Public Records Act 1973 (Vic)', schedule: 'Retention and Disposal Authority for Records of Local Government Functions (PROS 09/05)' },
    statements: { framework: 'Local Government (Planning and Reporting) Regulations 2020 and the Local Government Model Financial Report', notes: 'Annual financial statements, and the performance statement with the Local Government Performance Reporting Framework (LGPRF) indicators.' },
  },
  QLD: {
    state: 'QLD', name: 'Queensland', hasCouncils: true,
    rating: { act: 'Local Government Act 2009 (Qld) and the Local Government Regulation 2012 (Qld), Chapter 4', basis: 'Unimproved value or site value, as the Valuer-General determines', notes: 'General rates (differential categories allowed), separate and special rates and charges, and utility charges, set in the annual budget.' },
    levy: { name: 'Emergency Management Levy', onNotice: true, noticeName: 'Emergency Management Levy', notes: 'Collected by the council on the rate notice for the State under the Fire and Emergency Services Act 1990 (Qld).' },
    valuation: { authority: 'Queensland Valuer-General', file: 'Annual valuation and maintenance (amendment) files from the Valuer-General', notes: 'Annual valuations are issued in March for most local government areas.' },
    fines: { agency: 'State Penalties Enforcement Registry (SPER)', notes: 'Unpaid infringement notices are referred to SPER under the State Penalties Enforcement Act 1999 (Qld).' },
    animals: { acts: 'Animal Management (Cats and Dogs) Act 2008 (Qld)', registry: 'The council\'s own register (annual dog registration)', notes: 'Annual dog registration, cat registration where a local law requires it, and dangerous, menacing and restricted dog declarations.' },
    records: { authority: 'Queensland State Archives', act: 'Public Records Act 2023 (Qld)', schedule: 'Local Government Sector Retention and Disposal Schedule' },
    statements: { framework: 'Local Government Regulation 2012 (Qld) and the Department\'s Tropical Council model financial statements', notes: 'General purpose financial statements and the current-year and long-term financial sustainability statements.' },
  },
  SA: {
    state: 'SA', name: 'South Australia', hasCouncils: true,
    rating: { act: 'Local Government Act 1999 (SA), Chapter 10', basis: 'Capital value (site value or annual value where the council resolves)', notes: 'General rates (differential by land use or locality allowed), a fixed charge or minimum, separate rates and service charges.' },
    levy: { name: 'Emergency Services Levy', onNotice: false, noticeName: null, notes: 'Billed by RevenueSA on its own notice, not on the council rate notice.' },
    valuation: { authority: 'Valuer-General of South Australia', file: 'Annual valuation roll supply from the Valuer-General', notes: 'Valuations are annual; councils may adopt the Valuer-General\'s values or their own.' },
    fines: { agency: 'Fines Enforcement and Recovery Unit', notes: 'Expiation notices are referred to the Fines Enforcement and Recovery Officer under the Fines Enforcement and Debt Recovery Act 2017 (SA).' },
    animals: { acts: 'Dog and Cat Management Act 1995 (SA)', registry: 'Dogs and Cats Online (DACO)', notes: 'Annual dog registration through DACO, microchipping and desexing requirements, and control orders.' },
    records: { authority: 'State Records of South Australia', act: 'State Records Act 1997 (SA)', schedule: 'General Disposal Schedule 40 (Local Government Authorities)' },
    statements: { framework: 'Local Government (Financial Management) Regulations 2011 (SA) and the Model Financial Statements', notes: 'Annual financial statements in the form of the Model Financial Statements, with the financial indicators.' },
  },
  WA: {
    state: 'WA', name: 'Western Australia', hasCouncils: true,
    rating: { act: 'Local Government Act 1995 (WA), Part 6, Division 6', basis: 'Gross rental value (urban) or unimproved value (rural)', notes: 'General rates (differential allowed), minimum payments, specified area rates and service charges; pensioner and senior rebates under the Rates and Charges (Rebates and Deferments) Act 1992 (WA).' },
    levy: { name: 'Emergency Services Levy', onNotice: true, noticeName: 'emergency services levy', notes: 'Collected by the council on the rate notice for the State under the Fire and Emergency Services Act 1998 (WA).' },
    valuation: { authority: 'Landgate (Valuer-General)', file: 'Landgate valuation interim and general revaluation files (GRV and UV)', notes: 'Gross rental values are revalued every three to five years; unimproved values annually.' },
    fines: { agency: 'Fines Enforcement Registry', notes: 'Unpaid infringements are registered with the Fines Enforcement Registry under the Fines, Penalties and Infringement Notices Enforcement Act 1994 (WA).' },
    animals: { acts: 'Dog Act 1976 (WA) and Cat Act 2011 (WA)', registry: 'The council\'s own register', notes: 'Dog and cat registration (annual, three year or lifetime), sterilisation and microchipping, and dangerous dog declarations.' },
    records: { authority: 'State Records Office of Western Australia', act: 'State Records Act 2000 (WA)', schedule: 'General Disposal Authority for Local Government Records' },
    statements: { framework: 'Local Government (Financial Management) Regulations 1996 (WA) and the Australian Accounting Standards', notes: 'Annual financial report, the rate setting statement and the financial ratios.' },
  },
  TAS: {
    state: 'TAS', name: 'Tasmania', hasCouncils: true,
    rating: { act: 'Local Government Act 1993 (Tas), Part 9', basis: 'Assessed annual value, capital value or land value, as the council resolves', notes: 'General rates (variation by land use allowed), service rates and charges, and a fixed charge.' },
    levy: { name: 'Fire Service Contribution', onNotice: true, noticeName: 'Fire Service Contribution', notes: 'Collected by the council on the rate notice for the State Fire Commission under the Fire Service Act 1979 (Tas).' },
    valuation: { authority: 'Office of the Valuer-General (Tasmania)', file: 'Valuation roll and adjustment factor supply from the Valuer-General', notes: 'Fresh valuations about every six years, with adjustment factors in between.' },
    fines: { agency: 'Monetary Penalties Enforcement Service', notes: 'Unpaid infringement notices are referred under the Monetary Penalties Enforcement Act 2005 (Tas).' },
    animals: { acts: 'Dog Control Act 2000 (Tas) and Cat Management Act 2009 (Tas)', registry: 'The council\'s own register', notes: 'Annual dog registration, dangerous and restricted breed declarations, and the council\'s dog management policy.' },
    records: { authority: 'Libraries Tasmania (Tasmanian Archives)', act: 'Archives Act 1983 (Tas)', schedule: 'Disposal Schedule for Functional Records of Local Government' },
    statements: { framework: 'Local Government Act 1993 (Tas) and the Australian Accounting Standards, with the Audit Office model financial report', notes: 'Annual financial report and the financial sustainability indicators.' },
  },
  NT: {
    state: 'NT', name: 'Northern Territory', hasCouncils: true,
    rating: { act: 'Local Government Act 2019 (NT), Chapter 11', basis: 'Unimproved capital value (or a fixed charge basis the council declares)', notes: 'Rates declared annually, with differential rates, minimums and charges for waste.' },
    levy: { name: null, onNotice: false, noticeName: null, notes: 'No territory levy is collected on the council rate notice.' },
    valuation: { authority: 'Valuer-General (Northern Territory)', file: 'Valuation roll supply from the Valuer-General', notes: 'Valuations about every three years.' },
    fines: { agency: 'Fines Recovery Unit', notes: 'Unpaid infringement notices are referred under the Fines and Penalties (Recovery) Act 2001 (NT).' },
    animals: { acts: 'Council by-laws made under the Local Government Act 2019 (NT)', registry: 'The council\'s own register', notes: 'Dog and cat management is set by each council\'s by-laws.' },
    records: { authority: 'Northern Territory Archives Service', act: 'Information Act 2002 (NT)', schedule: 'Records Disposal Schedule for Local Government' },
    statements: { framework: 'Local Government (General) Regulations 2021 (NT) and the Australian Accounting Standards', notes: 'Annual financial statements and the annual report.' },
  },
  ACT: {
    state: 'ACT', name: 'Australian Capital Territory', hasCouncils: false,
    rating: { act: 'Rates Act 2004 (ACT)', basis: 'Average unimproved value', notes: 'The ACT has no local councils: rates are a territory charge.' },
    levy: { name: 'Fire and Emergency Services Levy', onNotice: true, noticeName: 'Fire and Emergency Services Levy', notes: 'Billed by the ACT Revenue Office with the rates.' },
    valuation: { authority: 'ACT Valuation Office', file: 'Territory unimproved values', notes: 'There are no local councils in the ACT.' },
    fines: { agency: 'Access Canberra', notes: 'There are no local councils in the ACT.' },
    animals: { acts: 'Domestic Animals Act 2000 (ACT)', registry: 'Domestic Animal Services', notes: 'There are no local councils in the ACT.' },
    records: { authority: 'ACT Territory Records Office', act: 'Territory Records Act 2002 (ACT)', schedule: 'Territory Records Disposal Schedules' },
    statements: { framework: 'Financial Management Act 1996 (ACT)', notes: 'There are no local councils in the ACT.' },
  },
};

/** The rows shown for one area, as [label, value] pairs, in reading order. */
export function areaRows(p: JurisdictionProfile, area: JurisdictionArea): Array<[string, string]> {
  switch (area) {
    case 'rating': return [['Act', p.rating.act], ['Basis of value', p.rating.basis], ['What it allows', p.rating.notes]];
    case 'levy': return [['Levy', p.levy.name || 'None'], ['On the council rate notice', p.levy.onNotice ? 'Yes' : 'No'], ['Notes', p.levy.notes]];
    case 'valuation': return [['From', p.valuation.authority], ['File', p.valuation.file], ['Notes', p.valuation.notes]];
    case 'fines': return [['Enforcement agency', p.fines.agency], ['Notes', p.fines.notes]];
    case 'animals': return [['Law', p.animals.acts], ['Registry', p.animals.registry], ['Notes', p.animals.notes]];
    case 'records': return [['Authority', p.records.authority], ['Act', p.records.act], ['Disposal schedule', p.records.schedule]];
    case 'statements': return [['Framework', p.statements.framework], ['What is produced', p.statements.notes]];
  }
}
