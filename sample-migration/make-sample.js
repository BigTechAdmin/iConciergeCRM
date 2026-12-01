/* =============================================================================
 * Generate a realistic *legacy-council* rating export — the kind of files a
 * council hands over when migrating off their old system. Deterministic, so it
 * reproduces exactly. Writes two files into this folder:
 *
 *   roll.csv           — one row per assessment (the rating roll)
 *   control-totals.csv — the old system's totals by category (what the migration
 *                        must reconcile to, to the cent)
 *
 * The fictional council is "Barunga Shire Council" (NSW). No real data.
 *
 * Usage:  node sample-migration/make-sample.js [count]     (default 2000)
 * ===========================================================================*/
const fs = require('fs');
const path = require('path');

const COUNT = Number(process.argv[2] || 2000);

// Deterministic pseudo-random from an integer seed (mulberry32).
function rng(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SUBURBS = [
  ['Barunga', '2887'], ['Kellerton', '2888'], ['Mount Ivory', '2889'],
  ['Wattle Flat', '2890'], ['Ardenvale', '2891'], ['Cobbers Creek', '2892'],
];
const STREETS = ['River', 'Church', 'Station', 'Mill', 'Bridge', 'Park', 'Hill', 'Forest', 'Market', 'Federation', 'Banksia', 'Kurrajong'];
const STREET_TYPES = ['Street', 'Road', 'Avenue', 'Lane', 'Place', 'Drive'];
const SURNAMES = ['Nguyen', 'Patel', 'Kelly', 'Zhang', 'Brown', 'Kowalski', 'Okafor', 'Rossi', 'Andersson', 'Haddad', 'Singh', 'Papadopoulos', 'Fletcher', 'Romano', 'Yilmaz'];
const FIRSTS = ['Margaret', 'David', 'Aroha', 'Wei', 'Sophie', 'James', 'Fatima', 'Liam', 'Priya', 'Tom', 'Grace', 'Hemi', 'Chloe', 'Sam', 'Ruby'];
const ORGS = ['Holdings', 'Pastoral Co', 'Investments', 'Enterprises', 'Nominees', 'Rural Pty Ltd', 'Property Group'];

// Category mix + land-value band (NSW-plausible) + whether pensioner rebates apply.
const CATS = [
  { code: 'Residential', weight: 62, lvMin: 180000, lvMax: 950000 },
  { code: 'Business', weight: 14, lvMin: 250000, lvMax: 2400000 },
  { code: 'Farmland', weight: 16, lvMin: 400000, lvMax: 3200000 },
  { code: 'Mixed', weight: 5, lvMin: 300000, lvMax: 1500000 },
  { code: 'Mining', weight: 3, lvMin: 600000, lvMax: 5000000 },
];
function pickCategory(r) {
  const total = CATS.reduce((s, c) => s + c.weight, 0);
  let x = r() * total;
  for (const c of CATS) { if ((x -= c.weight) < 0) return c; }
  return CATS[0];
}

const rows = [];
for (let i = 1; i <= COUNT; i++) {
  const r = rng(i * 2654435761);
  const cat = pickCategory(r);
  const [suburb, postcode] = SUBURBS[Math.floor(r() * SUBURBS.length)];
  const houseNo = 1 + Math.floor(r() * 480);
  const street = `${STREETS[Math.floor(r() * STREETS.length)]} ${STREET_TYPES[Math.floor(r() * STREET_TYPES.length)]}`;
  const address = `${houseNo} ${street}`;
  // Land value rounded to the nearest $1,000 (as VG values usually are).
  const landValue = Math.round((cat.lvMin + r() * (cat.lvMax - cat.lvMin)) / 1000) * 1000;
  const isOrg = cat.code !== 'Residential' && r() < 0.45;
  let ownerName, ownerType;
  if (isOrg) { ownerName = `${SURNAMES[Math.floor(r() * SURNAMES.length)]} ${ORGS[Math.floor(r() * ORGS.length)]}`; ownerType = 'organisation'; }
  else { ownerName = `${SURNAMES[Math.floor(r() * SURNAMES.length)]}, ${FIRSTS[Math.floor(r() * FIRSTS.length)]}`; ownerType = 'person'; }
  // Pensioner concession applies to some owner-occupied residential.
  const pensioner = cat.code === 'Residential' && r() < 0.18 ? 'Y' : 'N';
  // Opening arrears (balance brought forward from the old system): ~28% owe money.
  let openingArrears = 0;
  if (r() < 0.28) openingArrears = Math.round((80 + r() * 4800) * 100) / 100;
  rows.push({
    AssessmentNo: 'BSC' + String(100000 + i),
    PropertyAddress: address, Suburb: suburb, Postcode: postcode,
    RatingCategory: cat.code, LandValue: landValue,
    OwnerName: ownerName, OwnerType: ownerType, Pensioner: pensioner,
    OpeningArrears: openingArrears.toFixed(2),
  });
}

// ---- write roll.csv ---------------------------------------------------------
const cols = ['AssessmentNo', 'PropertyAddress', 'Suburb', 'Postcode', 'RatingCategory', 'LandValue', 'OwnerName', 'OwnerType', 'Pensioner', 'OpeningArrears'];
const esc = (v) => { const s = String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
const csv = [cols.join(',')].concat(rows.map((row) => cols.map((c) => esc(row[c])).join(','))).join('\n') + '\n';
fs.writeFileSync(path.join(__dirname, 'roll.csv'), csv);

// ---- write control-totals.csv (the old system's trial balance) --------------
const byCat = {};
for (const row of rows) {
  const g = (byCat[row.RatingCategory] ||= { n: 0, lv: 0, arr: 0 });
  g.n++; g.lv += Number(row.LandValue); g.arr += Number(row.OpeningArrears);
}
const ctCols = ['RatingCategory', 'Assessments', 'TotalLandValue', 'TotalOpeningArrears'];
const ctLines = [ctCols.join(',')];
let tN = 0, tLv = 0, tArr = 0;
for (const cat of CATS.map((c) => c.code)) {
  const g = byCat[cat]; if (!g) continue;
  ctLines.push([cat, g.n, g.lv.toFixed(2), g.arr.toFixed(2)].join(','));
  tN += g.n; tLv += g.lv; tArr += g.arr;
}
ctLines.push(['TOTAL', tN, tLv.toFixed(2), tArr.toFixed(2)].join(','));
fs.writeFileSync(path.join(__dirname, 'control-totals.csv'), ctLines.join('\n') + '\n');

console.log(`Wrote ${rows.length} assessments to roll.csv`);
console.log(`Control totals: ${tN} assessments, land value $${tLv.toLocaleString()}, opening arrears $${tArr.toFixed(2)}`);
