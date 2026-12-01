#!/usr/bin/env node
/* =============================================================================
 * THE CATALOGUE OF THE PRODUCT'S OWN WORDING (build 22).
 *
 * Every phrase a person can read in the staff app, the resident app, or a
 * message the server sends back, collected from the source with the TypeScript
 * parser: JSX text, string literals and template literals (whose ${...} parts
 * become {0}, {1}, ...).
 *
 * WHY IT EXISTS. Live translation sends wording to the council's AI provider.
 * The server translates ONLY text that is in this catalogue, so a resident's
 * name, an address, a description someone typed, or any other record data can
 * never be sent: it is not the product's wording, so it is not in here.
 *
 * Run before the gate (like gen-reflow). The i18n self-test fails if the
 * catalogue is out of date with the source.
 *
 *   node db/gen-i18n-catalogue.js           write apps/api/i18n/catalogue.json
 *   node db/gen-i18n-catalogue.js --check   exit 1 if it would change
 * ===========================================================================*/
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const ROOT = path.join(__dirname, '..');
const ts = require(path.join(ROOT, 'apps', 'api', 'node_modules', 'typescript'));
const OUT = path.join(ROOT, 'apps', 'api', 'i18n', 'catalogue.json');
const SOURCES = [path.join(ROOT, 'apps', 'web', 'src'), path.join(ROOT, 'apps', 'mobile', 'src'), path.join(ROOT, 'apps', 'api', 'src')];

/* Attributes whose values are never shown to a person. */
const CODE_ATTRS = new Set(['className', 'style', 'key', 'id', 'testID', 'href', 'src', 'type', 'name', 'role', 'htmlFor', 'gridId', 'remember', 'variant', 'kind', 'icon', 'color', 'tone', 'nativeID', 'autoComplete', 'autoCapitalize', 'keyboardType', 'inputMode', 'textContentType', 'returnKeyType', 'accessibilityRole', 'method', 'target', 'rel', 'lang', 'dir', 'value', 'mode', 'size', 'align', 'width', 'height']);
/* Calls whose string arguments are code, not wording. */
const CODE_CALLS = /^(query|withUser|require|import|addEventListener|removeEventListener|getElementById|querySelector|querySelectorAll|createElement|setAttribute|getAttribute|getItem|setItem|removeItem|match|test|replace|split|join|startsWith|endsWith|includes|indexOf|padStart|toFixed|localeCompare|Get|Post|Put|Patch|Delete|Controller|PermModule|PermScope|RequirePermission|Header|Query|Param|navigate|fetchDocument|req|get|post|put|patch|del|nextval|format|EXECUTE|on|emit|registerAssistantScreen|assertResidentModule|assertModuleEnabled|rule|ruleOrNull|seq|toLocaleDateString|toLocaleString|Intl\.\w+|RegExp|Symbol)$/;

const looksLikeWording = (s) => {
  const t = s.trim();
  if (t.length < 2 || t.length > 600) return false;
  if (!/[A-Za-z]/.test(t)) return false;
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\ufffd]/.test(t)) return false;   // control characters are never wording
  if (/^(https?:|mailto:|tel:|data:|\/|\.\/|#|@|lg-|var\(--)/.test(t)) return false;
  if (/\b(SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP)\b.*\b(FROM|INTO|SET|TABLE|WHERE|VALUES)\b/.test(t)) return false;
  if (/\b(ILIKE|COALESCE|NULLIF|LEFT JOIN|GROUP BY|ORDER BY|IS NOT NULL|IS NULL)\b|::[a-z]|\$\{|\$\d|=\s*ANY\(/.test(t)) return false;   // SQL fragments
  if (/^[\w.:\-/[\]]+$/.test(t) && !/^[A-Z][a-z]+$/.test(t) && !/^[A-Z][A-Za-z]+(?: [A-Za-z]+)*$/.test(t)) return false;   // identifiers, keys, codes
  if (/^[a-z]+(?:[A-Z][a-z0-9]*)+$/.test(t)) return false;                       // camelCase
  if (/^[a-z0-9_]+$/.test(t)) return false;                                       // snake_case / lower keys
  if (/^[A-Z0-9_]+$/.test(t) && t.length > 3) return false;                       // CONSTANTS
  if (/^[\d\s.,:%$()+\-/]+[A-Za-z]{0,2}$/.test(t)) return false;                  // numbers and units
  if (/^(application|text|image|font)\/[\w.+-]+/.test(t)) return false;            // MIME types
  return true;
};
const norm = (s) => s.replace(/\s+/g, ' ').trim();

const strings = new Set();
const patterns = new Set();
function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (!/node_modules|dist|__tests__|\.expo/.test(e.name)) walk(p); continue; }
    if (!/\.(tsx?|jsx?)$/.test(e.name) || /\.(spec|test)\.|\.d\.ts$/.test(e.name)) continue;
    scan(p);
  }
}
function scan(file) {
  const src = fs.readFileSync(file, 'utf8');
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const isCode = (node) => {
    for (let p = node.parent, depth = 0; p && depth < 4; p = p.parent, depth++) {
      if (ts.isImportDeclaration(p) || ts.isExportDeclaration(p) || ts.isImportTypeNode?.(p) || ts.isExternalModuleReference(p)) return true;
      if (ts.isJsxAttribute(p)) return CODE_ATTRS.has(p.name.getText(sf));
      if (ts.isPropertyAssignment(p) && p.name === node) return true;
      if (ts.isPropertyAssignment(p) && depth === 0 && /^(key|code|kind|status|type|className|icon|tone|color|module|moduleCode|categoryCode|topicCode|linkScreen|eventKey|gridId|value|to|field|sort|align|path|p|m|how|entity|rule|action|where|set|columns|scope|permission|screen|section|nav|tab|route|method|format|unit|mime|contentType)$/.test(p.name.getText(sf))) return true;
      if (ts.isElementAccessExpression(p) || ts.isLiteralTypeNode(p) || ts.isTypeReferenceNode(p) || ts.isCaseClause(p)) return true;
      if (ts.isBinaryExpression(p) && /===|!==|==|!=/.test(p.operatorToken.getText(sf))) return true;
      if (ts.isCallExpression(p)) {
        const callee = p.expression.getText(sf).split('.').pop();
        if (CODE_CALLS.test(callee)) return true;
        return false;
      }
      if (ts.isDecorator(p)) return true;
    }
    return false;
  };
  const visit = (node) => {
    if (ts.isJsxText(node)) {
      const t = norm(node.getText(sf));
      if (looksLikeWording(t)) strings.add(t);
    } else if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      if (!isCode(node)) { const t = norm(node.text); if (looksLikeWording(t)) strings.add(t); }
    } else if (ts.isTemplateExpression(node)) {
      if (!isCode(node)) {
        let pat = node.head.text; let i = 0;
        for (const span of node.templateSpans) { pat += `{${i++}}` + span.literal.text; }
        const t = norm(pat);
        const fixed = t.replace(/\{\d+\}/g, ' ');
        if (/[A-Za-z]{3,}/.test(fixed) && looksLikeWording(fixed) && !/^\s*\{\d+\}\s*$/.test(t)) patterns.add(t);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
}
for (const d of SOURCES) if (fs.existsSync(d)) walk(d);
/* Names, addresses and other values that are DATA in the sample council (the
   seed files) are never wording, even where the source quotes one as an
   example, so they are taken out: a person's name is never sent. */
const seedDir = path.join(ROOT, 'db', 'seed');
const seedValues = new Set();
if (fs.existsSync(seedDir)) for (const f of fs.readdirSync(seedDir).filter((x) => x.endsWith('.sql'))) {
  for (const m of fs.readFileSync(path.join(seedDir, f), 'utf8').matchAll(/'((?:[^']|'')+)'/g)) seedValues.add(m[1].replace(/''/g, "'").trim());
}
// Two capitalised words can be a field label as easily as a name ("First Name",
// "Expiry Date"): a phrase with an ordinary form word in it is wording, not a person.
const FORM_WORDS = new Set(['Name', 'Names', 'First', 'Last', 'Middle', 'Given', 'Family', 'Date', 'Number', 'Type', 'Status', 'Details', 'Detail', 'Phone', 'Email', 'Mobile', 'Code', 'Title', 'Account', 'Request', 'Requests', 'Service', 'Services', 'Notice', 'Notices', 'Permit', 'Permits', 'Licence', 'Fee', 'Fees', 'Total', 'Amount', 'New', 'Open', 'Report', 'Officer', 'Customer', 'Property', 'Contact', 'Postcode', 'Description', 'Category', 'Reference', 'Owner', 'Applicant', 'Birth', 'Expiry', 'Issue', 'State', 'Method', 'Preferred', 'Settings', 'Information']);
const isPersonOrPlace = (t) => seedValues.has(t) && !t.split(/[ ,]+/).some((w) => FORM_WORDS.has(w)) && /^[A-Z][a-z'’-]+(?:,? [A-Z][a-z'’-]+){1,3}$|^\d+[A-Z]? [A-Z]/.test(t);
for (const t of [...strings]) if (isPersonOrPlace(t)) strings.delete(t);
const out = { note: 'Generated by db/gen-i18n-catalogue.js from the source. Do not edit by hand.', strings: [...strings].sort(), patterns: [...patterns].sort() };
out.hash = crypto.createHash('sha256').update(JSON.stringify([out.strings, out.patterns])).digest('hex').slice(0, 16);
const text = JSON.stringify(out) + '\n';
if (process.argv.includes('--check')) {
  const cur = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (cur !== text) { console.error(`i18n catalogue is out of date (would be ${out.strings.length} strings, ${out.patterns.length} patterns). Run node db/gen-i18n-catalogue.js`); process.exit(1); }
  console.log(`i18n catalogue up to date: ${out.strings.length} strings, ${out.patterns.length} patterns.`);
  process.exit(0);
}
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, text);
console.log(`i18n catalogue: ${out.strings.length} strings, ${out.patterns.length} patterns, ${(text.length / 1024).toFixed(0)} KB, hash ${out.hash}.`);
