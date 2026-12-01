/* =============================================================================
 * THE XML A SAML IDENTITY PROVIDER SENDS, READ AND CHECKED WITHOUT A LIBRARY
 *
 *   parseXml      a strict, small parser: elements, attributes, text, CDATA,
 *                 comments and processing instructions. A DOCTYPE is refused
 *                 outright, which is what closes external entities and entity
 *                 expansion: a SAML response never has one.
 *   excC14n       Exclusive XML Canonicalization 1.0 without comments
 *                 (http://www.w3.org/2001/10/xml-exc-c14n#), with the
 *                 InclusiveNamespaces PrefixList, over one element, optionally
 *                 leaving one descendant out (the enveloped signature).
 *   verifySignedElement  the XML signature over one element, checked the way
 *                 that defeats signature wrapping: the element that is trusted
 *                 is the one the verified Reference points at, found by an ID
 *                 that must be unique in the document, and nothing else.
 * ===========================================================================*/
import { createHash, createPublicKey, verify as cryptoVerify, X509Certificate } from 'node:crypto';

export const NS_DS = 'http://www.w3.org/2000/09/xmldsig#';
export const NS_SAMLP = 'urn:oasis:names:tc:SAML:2.0:protocol';
export const NS_SAML = 'urn:oasis:names:tc:SAML:2.0:assertion';
const NS_XML = 'http://www.w3.org/XML/1998/namespace';
const NS_XMLNS = 'http://www.w3.org/2000/xmlns/';
const EXC_C14N = 'http://www.w3.org/2001/10/xml-exc-c14n#';
const ENVELOPED = 'http://www.w3.org/2000/09/xmldsig#enveloped-signature';

export interface XAttr { name: string; prefix: string | null; local: string; value: string; ns: string | null }
export interface XElement {
  type: 'element'; name: string; prefix: string | null; local: string; ns: string | null;
  attrs: XAttr[];
  /** Namespace declarations made ON this element: prefix ('' for default) to URI. */
  nsDecl: Map<string, string>;
  children: XNode[];
  parent: XElement | null;
}
export type XNode = XElement | { type: 'text'; value: string } | { type: 'comment'; value: string } | { type: 'pi'; target: string; value: string };

export class XmlError extends Error {}

const ENT: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
function decodeEntities(s: string, where: string): string {
  if (/&(?!(?:#x[0-9a-fA-F]+|#[0-9]+|[A-Za-z][A-Za-z0-9]*);)/.test(s)) throw new XmlError(`A bare & in ${where}.`);
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[A-Za-z][A-Za-z0-9]*);/g, (_m, e: string) => {
    if (e[0] === '#') {
      const cp = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      if (!Number.isFinite(cp) || cp > 0x10ffff) throw new XmlError(`Bad character reference in ${where}.`);
      return String.fromCodePoint(cp);
    }
    if (!(e in ENT)) throw new XmlError(`Unknown entity &${e}; in ${where}.`);
    return ENT[e];
  });
}

/** Parse a whole document; returns the root element. */
export function parseXml(input: string): XElement {
  let s = String(input ?? '');
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
  s = s.replace(/\r\n?/g, '\n');
  if (s.length > 2_000_000) throw new XmlError('The XML is too large.');
  let i = 0;
  let root: XElement | null = null;
  const stack: XElement[] = [];
  const NAME = /[A-Za-z_][\w.\-]*(?::[A-Za-z_][\w.\-]*)?/y;
  const readName = () => { NAME.lastIndex = i; const m = NAME.exec(s); if (!m) throw new XmlError(`A name was expected at ${i}.`); i += m[0].length; return m[0]; };
  const skipWs = () => { while (i < s.length && /\s/.test(s[i])) i++; };
  const resolve = (el: XElement, prefix: string | null, isAttr: boolean): string | null => {
    if (prefix === 'xml') return NS_XML;
    if (prefix === null && isAttr) return null;
    const key = prefix ?? '';
    for (let e: XElement | null = el; e; e = e.parent) if (e.nsDecl.has(key)) { const v = e.nsDecl.get(key)!; return v === '' ? null : v; }
    if (prefix) throw new XmlError(`The prefix ${prefix} is not declared.`);
    return null;
  };
  while (i < s.length) {
    if (s.startsWith('<?', i)) {
      const end = s.indexOf('?>', i); if (end < 0) throw new XmlError('An unclosed processing instruction.');
      const body = s.slice(i + 2, end); i = end + 2;
      const m = /^([A-Za-z_][\w.\-:]*)\s*([\s\S]*)$/.exec(body);
      if (!m) throw new XmlError('A bad processing instruction.');
      if (m[1].toLowerCase() === 'xml') { if (stack.length || root) throw new XmlError('The XML declaration is not at the start.'); continue; }
      if (stack.length) stack[stack.length - 1].children.push({ type: 'pi', target: m[1], value: m[2] });
      continue;
    }
    if (s.startsWith('<!--', i)) {
      const end = s.indexOf('-->', i + 4); if (end < 0) throw new XmlError('An unclosed comment.');
      if (stack.length) stack[stack.length - 1].children.push({ type: 'comment', value: s.slice(i + 4, end) });
      i = end + 3; continue;
    }
    if (s.startsWith('<![CDATA[', i)) {
      if (!stack.length) throw new XmlError('Text outside the root element.');
      const end = s.indexOf(']]>', i); if (end < 0) throw new XmlError('An unclosed CDATA section.');
      stack[stack.length - 1].children.push({ type: 'text', value: s.slice(i + 9, end) });
      i = end + 3; continue;
    }
    if (s.startsWith('<!', i)) throw new XmlError('A DOCTYPE or other declaration is not accepted.');
    if (s.startsWith('</', i)) {
      i += 2; const name = readName(); skipWs();
      if (s[i] !== '>') throw new XmlError('A bad end tag.');
      i++;
      const top = stack.pop();
      if (!top || top.name !== name) throw new XmlError(`The end tag ${name} does not match.`);
      continue;
    }
    if (s[i] === '<') {
      i++;
      const name = readName();
      const raw: Array<[string, string]> = [];
      for (;;) {
        skipWs();
        if (s[i] === '>' || s.startsWith('/>', i)) break;
        const an = readName(); skipWs();
        if (s[i] !== '=') throw new XmlError(`The attribute ${an} has no value.`);
        i++; skipWs();
        const q = s[i]; if (q !== '"' && q !== "'") throw new XmlError(`The attribute ${an} is not quoted.`);
        const end = s.indexOf(q, i + 1); if (end < 0) throw new XmlError('An unclosed attribute value.');
        const v = s.slice(i + 1, end);
        if (v.includes('<')) throw new XmlError('A < inside an attribute value.');
        // Attribute value normalisation for CDATA attributes: each whitespace
        // character becomes a space BEFORE references are expanded.
        raw.push([an, decodeEntities(v.replace(/[\t\n]/g, ' '), `the attribute ${an}`)]);
        i = end + 1;
      }
      const selfClose = s.startsWith('/>', i);
      i += selfClose ? 2 : 1;
      const parent = stack.length ? stack[stack.length - 1] : null;
      if (!parent && root) throw new XmlError('More than one root element.');
      const [p, l] = name.includes(':') ? name.split(':') : [null, name];
      const el: XElement = { type: 'element', name, prefix: p, local: l, ns: null, attrs: [], nsDecl: new Map(), children: [], parent };
      const seen = new Set<string>();
      for (const [an, v] of raw) {
        if (seen.has(an)) throw new XmlError(`The attribute ${an} appears twice.`);
        seen.add(an);
        if (an === 'xmlns') el.nsDecl.set('', v);
        else if (an.startsWith('xmlns:')) { if (!v) throw new XmlError('A prefix cannot be undeclared in XML 1.0.'); el.nsDecl.set(an.slice(6), v); }
      }
      el.ns = resolve(el, p, false);
      for (const [an, v] of raw) {
        if (an === 'xmlns' || an.startsWith('xmlns:')) continue;
        const [ap, al] = an.includes(':') ? an.split(':') : [null, an];
        el.attrs.push({ name: an, prefix: ap, local: al, value: v, ns: resolve(el, ap, true) });
      }
      const keys = new Set<string>();
      for (const a of el.attrs) { const k = `${a.ns}|${a.local}`; if (keys.has(k)) throw new XmlError('Two attributes with the same expanded name.'); keys.add(k); }
      if (parent) parent.children.push(el); else root = el;
      if (!selfClose) stack.push(el);
      continue;
    }
    const next = s.indexOf('<', i);
    const text = s.slice(i, next < 0 ? s.length : next);
    if (stack.length) stack[stack.length - 1].children.push({ type: 'text', value: decodeEntities(text, 'text') });
    else if (text.trim()) throw new XmlError('Text outside the root element.');
    i = next < 0 ? s.length : next;
  }
  if (stack.length) throw new XmlError(`The element ${stack[stack.length - 1].name} is not closed.`);
  if (!root) throw new XmlError('There is no root element.');
  return root;
}

// ---------------------------------------------------------------------------
//  Walking
// ---------------------------------------------------------------------------
export const kids = (el: XElement, ns?: string, local?: string): XElement[] =>
  el.children.filter((c): c is XElement => c.type === 'element' && (ns === undefined || c.ns === ns) && (local === undefined || c.local === local));
export const kid = (el: XElement, ns: string, local: string) => kids(el, ns, local)[0] || null;
export function descendants(el: XElement, ns?: string, local?: string): XElement[] {
  const out: XElement[] = [];
  const walk = (e: XElement) => { for (const c of kids(e)) { if ((ns === undefined || c.ns === ns) && (local === undefined || c.local === local)) out.push(c); walk(c); } };
  walk(el);
  return out;
}
export const attr = (el: XElement, local: string, ns: string | null = null) => el.attrs.find((a) => a.local === local && a.ns === ns)?.value ?? null;
export function textOf(el: XElement | null): string {
  if (!el) return '';
  return el.children.map((c) => (c.type === 'text' ? c.value : c.type === 'element' ? textOf(c) : '')).join('');
}
/** Every in-scope namespace binding at an element, nearest wins. */
function inScope(el: XElement | null): Map<string, string> {
  const chain: XElement[] = [];
  for (let e = el; e; e = e.parent) chain.unshift(e);
  const m = new Map<string, string>();
  for (const e of chain) for (const [k, v] of e.nsDecl) m.set(k, v);
  return m;
}

// ---------------------------------------------------------------------------
//  Exclusive canonicalisation
// ---------------------------------------------------------------------------
const escText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r/g, '&#xD;');
const escAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;').replace(/\t/g, '&#x9;').replace(/\n/g, '&#xA;').replace(/\r/g, '&#xD;');

/**
 * Exclusive XML Canonicalization (without comments) of `apex` and its
 * descendants. `omit` is left out entirely (the enveloped signature).
 * `inclusive` is the InclusiveNamespaces PrefixList ('#default' for the
 * default namespace).
 */
export function excC14n(apex: XElement, opts: { omit?: XElement | null; inclusive?: string[] } = {}): string {
  const inclusive = new Set((opts.inclusive || []).map((p) => (p === '#default' ? '' : p)));
  const out: string[] = [];
  const start = inScope(apex);
  // `rendered` is what the nearest OUTPUT ancestor has rendered: prefix to URI.
  const render = (el: XElement, scope: Map<string, string>, rendered: Map<string, string>) => {
    const here = new Map(scope);
    if (el !== apex) for (const [k, v] of el.nsDecl) here.set(k, v);
    const used = new Set<string>();
    used.add(el.prefix ?? '');
    for (const a of el.attrs) if (a.prefix && a.prefix !== 'xml') used.add(a.prefix);
    for (const p of inclusive) if (here.has(p)) used.add(p);
    const decls: Array<[string, string]> = [];
    const next = new Map(rendered);
    for (const p of used) {
      const uri = here.get(p) ?? '';
      if (p === '') {
        const prev = rendered.get('') ?? '';
        if (uri === prev) continue;
        decls.push(['', uri]); next.set('', uri);
        continue;
      }
      if (!here.has(p)) continue;
      if (rendered.get(p) === uri) continue;
      decls.push([p, uri]); next.set(p, uri);
    }
    decls.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    const attrs = [...el.attrs].sort((a, b) => {
      const an = a.ns ?? '', bn = b.ns ?? '';
      if (an !== bn) return an < bn ? -1 : 1;
      return a.local < b.local ? -1 : a.local > b.local ? 1 : 0;
    });
    out.push('<', el.name);
    for (const [p, uri] of decls) out.push(p ? ` xmlns:${p}="${escAttr(uri)}"` : ` xmlns="${escAttr(uri)}"`);
    for (const a of attrs) out.push(` ${a.name}="${escAttr(a.value)}"`);
    out.push('>');
    for (const c of el.children) {
      if (c.type === 'text') out.push(escText(c.value));
      else if (c.type === 'element') { if (c !== opts.omit) render(c, here, next); }
      else if (c.type === 'pi') out.push(`<?${c.target}${c.value ? ' ' + c.value : ''}?>`);
    }
    out.push('</', el.name, '>');
  };
  const scope = new Map(start);
  render(apex, scope, new Map());
  return out.join('');
}

// ---------------------------------------------------------------------------
//  The signature
// ---------------------------------------------------------------------------
const DIGESTS: Record<string, string> = {
  'http://www.w3.org/2001/04/xmlenc#sha256': 'sha256',
  'http://www.w3.org/2001/04/xmlenc#sha512': 'sha512',
  'http://www.w3.org/2000/09/xmldsig#sha1': 'sha1',
};
const SIGS: Record<string, string> = {
  'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256': 'sha256',
  'http://www.w3.org/2001/04/xmldsig-more#rsa-sha512': 'sha512',
  'http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha256': 'sha256',
  'http://www.w3.org/2000/09/xmldsig#rsa-sha1': 'sha1',
};

export function certificateKey(pemOrBase64: string) {
  const raw = String(pemOrBase64 || '').trim();
  const pem = raw.includes('BEGIN CERTIFICATE') ? raw
    : `-----BEGIN CERTIFICATE-----\n${raw.replace(/\s+/g, '').replace(/(.{64})/g, '$1\n')}\n-----END CERTIFICATE-----\n`;
  const cert = new X509Certificate(pem);
  return { cert, key: createPublicKey(cert.publicKey.export({ format: 'pem', type: 'spki' })) };
}

/** Every element carrying an ID attribute, by value; a repeated ID throws. */
function idIndex(root: XElement): Map<string, XElement> {
  const m = new Map<string, XElement>();
  const walk = (e: XElement) => {
    for (const a of e.attrs) {
      if (a.ns === null && (a.local === 'ID' || a.local === 'Id' || a.local === 'AssertionID')) {
        if (m.has(a.value)) throw new XmlError(`The ID ${a.value} appears more than once, which is how a signature is wrapped. Refused.`);
        m.set(a.value, e);
      }
    }
    for (const c of kids(e)) walk(c);
  };
  walk(root);
  return m;
}

/**
 * Verify the ds:Signature that is a direct child of `holder`, and return the
 * element its single Reference points at, which must be `holder` itself.
 * Throws with a reason on anything less than a clean verification.
 */
export function verifySignedElement(root: XElement, holder: XElement, keys: Array<ReturnType<typeof certificateKey>>, opts: { allowSha1?: boolean } = {}): XElement {
  const sigs = kids(holder, NS_DS, 'Signature');
  if (sigs.length !== 1) throw new XmlError(sigs.length ? 'More than one signature on the element.' : 'The element is not signed.');
  const sig = sigs[0];
  const si = kid(sig, NS_DS, 'SignedInfo');
  const sv = kid(sig, NS_DS, 'SignatureValue');
  if (!si || !sv) throw new XmlError('The signature is incomplete.');
  const cm = attr(kid(si, NS_DS, 'CanonicalizationMethod')!, 'Algorithm');
  if (cm !== EXC_C14N) throw new XmlError(`Only exclusive canonicalisation is accepted, not ${cm}.`);
  const smAlg = attr(kid(si, NS_DS, 'SignatureMethod')!, 'Algorithm') || '';
  const sigHash = SIGS[smAlg];
  if (!sigHash || (sigHash === 'sha1' && !opts.allowSha1)) throw new XmlError(`The signature method ${smAlg} is not accepted.`);
  const refs = kids(si, NS_DS, 'Reference');
  if (refs.length !== 1) throw new XmlError('The signature must have exactly one reference.');
  const ref = refs[0];
  const uri = attr(ref, 'URI') || '';
  if (!uri.startsWith('#')) throw new XmlError('The signature does not point at an element by its ID.');
  const ids = idIndex(root);
  const target = ids.get(uri.slice(1));
  if (!target || target !== holder) throw new XmlError('The signature does not cover the element it sits on.');
  const transforms = kids(kid(ref, NS_DS, 'Transforms') || ({ children: [] } as any), NS_DS, 'Transform');
  let inclusive: string[] = [];
  let sawC14n = false;
  for (const t of transforms) {
    const alg = attr(t, 'Algorithm');
    if (alg === ENVELOPED) continue;
    if (alg === EXC_C14N) {
      sawC14n = true;
      const inc = kids(t).find((x) => x.local === 'InclusiveNamespaces');
      if (inc) inclusive = (attr(inc, 'PrefixList') || '').split(/\s+/).filter(Boolean);
      continue;
    }
    throw new XmlError(`The transform ${alg} is not accepted.`);
  }
  if (!sawC14n && transforms.length > 1) throw new XmlError('The reference is not canonicalised.');
  const dmAlg = attr(kid(ref, NS_DS, 'DigestMethod')!, 'Algorithm') || '';
  const dHash = DIGESTS[dmAlg];
  if (!dHash || (dHash === 'sha1' && !opts.allowSha1)) throw new XmlError(`The digest method ${dmAlg} is not accepted.`);
  const digest = createHash(dHash).update(excC14n(target, { omit: sig, inclusive }), 'utf8').digest('base64');
  const want = textOf(kid(ref, NS_DS, 'DigestValue')).replace(/\s+/g, '');
  if (digest !== want) throw new XmlError('The signed content has been changed since it was signed.');
  const siInc = kids(kid(si, NS_DS, 'CanonicalizationMethod')!).find((x) => x.local === 'InclusiveNamespaces');
  const canonicalSi = excC14n(si, { inclusive: siInc ? (attr(siInc, 'PrefixList') || '').split(/\s+/).filter(Boolean) : [] });
  const value = Buffer.from(textOf(sv).replace(/\s+/g, ''), 'base64');
  const ok = keys.some((k) => {
    try {
      const isEc = k.key.asymmetricKeyType === 'ec';
      return cryptoVerify(sigHash, Buffer.from(canonicalSi, 'utf8'), isEc ? { key: k.key, dsaEncoding: 'ieee-p1363' } : k.key, value);
    } catch { return false; }
  });
  if (!ok) throw new XmlError('The signature does not match the identity provider\'s certificate.');
  return target;
}

export const XMLNS = { NS_XMLNS };
