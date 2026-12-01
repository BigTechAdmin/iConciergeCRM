import * as crypto from 'crypto';
import type { Credential } from './credential';
import { xmlEscape } from './payevnt';

/* =============================================================================
 * THE ATO's SBR2 CHANNEL: an ebMS3 (OASIS ebXML Messaging 3.0, AS4 profile)
 * user message over HTTPS, signed with WS-Security.
 *
 *   SOAP 1.2 envelope
 *     Header
 *       eb:Messaging      who it is from (the software), who to (the ATO), the
 *                         service and action (payevnt.0004.2020.submit or
 *                         .update), the message and conversation ids, and a
 *                         PartInfo for each payload part
 *       wsse:Security     a timestamp, the token (the ATO STS's SAML assertion
 *                         when an STS is configured, otherwise the machine
 *                         credential's certificate), and an XML signature over
 *                         the timestamp, the Messaging header, the body and
 *                         every attachment
 *     Body                empty, as AS4 carries business documents as parts
 *   MIME parts            the payer record, then each payee record
 *
 * SIGNING WITHOUT A LIBRARY. The signed elements are written here in their
 * exclusive canonical form (each declares exactly the namespaces it uses,
 * attributes in canonical order, no empty-element shorthand), so the bytes
 * digested are the canonical bytes. Attachments are digested over their
 * content (the Attachment-Content-Signature-Transform).
 *
 * The ATO's ebMS3 Web Service Implementation Guide and Service Registry give
 * the exact party identifiers, service names and endpoints; they are settings,
 * not code, and the conformance run in EVTE is what proves this envelope.
 * ========================================================================== */
const NS = {
  s: 'http://www.w3.org/2003/05/soap-envelope',
  eb: 'http://docs.oasis-open.org/ebxml-msg/ebms/v3.0/ns/core/200704/',
  wsse: 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd',
  wsu: 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd',
  ds: 'http://www.w3.org/2000/09/xmldsig#',
  saml: 'urn:oasis:names:tc:SAML:2.0:assertion',
  wst: 'http://docs.oasis-open.org/ws-sx/ws-trust/200512',
  wsa: 'http://www.w3.org/2005/08/addressing',
};
const X509V3 = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-x509-token-profile-1.0#X509v3';
const B64 = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-soap-message-security-1.0#Base64Binary';
const EXC = 'http://www.w3.org/2001/10/xml-exc-c14n#';
const SWA = 'http://docs.oasis-open.org/wss/oasis-wss-SwAProfile-1.1#Attachment-Content-Signature-Transform';
const sha256 = (b: string | Buffer) => crypto.createHash('sha256').update(b).digest('base64');

export type EbmsParts = Array<{ cid: string; xml: string }>;
export type EbmsInput = {
  messageId: string; conversationId: string; timestamp: string;
  fromPartyId: string; fromPartyType: string; fromRole: string;
  toPartyId: string; toPartyType: string; toRole: string;
  service: string; action: string; agreementRef?: string | null;
  parts: EbmsParts;
};

function messaging(m: EbmsInput): string {
  const partInfo = m.parts.map((p, i) => `<eb:PartInfo href="cid:${xmlEscape(p.cid)}"><eb:PartProperties><eb:Property name="DocumentType">${i === 0 ? 'PAYEVNT' : 'PAYEVNTEMP'}</eb:Property><eb:Property name="MimeType">application/xml</eb:Property></eb:PartProperties></eb:PartInfo>`).join('');
  return `<eb:Messaging xmlns:eb="${NS.eb}" xmlns:s="${NS.s}" xmlns:wsu="${NS.wsu}" s:mustUnderstand="true" wsu:Id="messaging">`
    + `<eb:UserMessage><eb:MessageInfo><eb:Timestamp>${m.timestamp}</eb:Timestamp><eb:MessageId>${xmlEscape(m.messageId)}</eb:MessageId></eb:MessageInfo>`
    + `<eb:PartyInfo><eb:From><eb:PartyId type="${xmlEscape(m.fromPartyType)}">${xmlEscape(m.fromPartyId)}</eb:PartyId><eb:Role>${xmlEscape(m.fromRole)}</eb:Role></eb:From>`
    + `<eb:To><eb:PartyId type="${xmlEscape(m.toPartyType)}">${xmlEscape(m.toPartyId)}</eb:PartyId><eb:Role>${xmlEscape(m.toRole)}</eb:Role></eb:To></eb:PartyInfo>`
    + `<eb:CollaborationInfo>${m.agreementRef ? `<eb:AgreementRef>${xmlEscape(m.agreementRef)}</eb:AgreementRef>` : ''}<eb:Service>${xmlEscape(m.service)}</eb:Service><eb:Action>${xmlEscape(m.action)}</eb:Action><eb:ConversationId>${xmlEscape(m.conversationId)}</eb:ConversationId></eb:CollaborationInfo>`
    + `<eb:PayloadInfo>${partInfo}</eb:PayloadInfo></eb:UserMessage></eb:Messaging>`;
}
const body = () => `<s:Body xmlns:s="${NS.s}" xmlns:wsu="${NS.wsu}" wsu:Id="body"></s:Body>`;
const timestampEl = (created: string, expires: string) => `<wsu:Timestamp xmlns:wsu="${NS.wsu}" wsu:Id="ts"><wsu:Created>${created}</wsu:Created><wsu:Expires>${expires}</wsu:Expires></wsu:Timestamp>`;

function reference(uri: string, digest: string, attachment = false) {
  return `<ds:Reference URI="${uri}"><ds:Transforms><ds:Transform Algorithm="${attachment ? SWA : EXC}"></ds:Transform></ds:Transforms><ds:DigestMethod Algorithm="http://www.w3.org/2001/04/xmlenc#sha256"></ds:DigestMethod><ds:DigestValue>${digest}</ds:DigestValue></ds:Reference>`;
}

/** The signature: SignedInfo in canonical form, signed RSA-SHA256 (or the
 *  credential's own algorithm for an EC key) with the machine credential. */
export function sign(cred: Credential, refs: Array<{ uri: string; canonical: string | Buffer; attachment?: boolean }>, keyInfo: string): string {
  const signedInfo = `<ds:SignedInfo xmlns:ds="${NS.ds}"><ds:CanonicalizationMethod Algorithm="${EXC}"></ds:CanonicalizationMethod>`
    + `<ds:SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#rsa-sha256"></ds:SignatureMethod>`
    + refs.map((r) => reference(r.uri, sha256(r.canonical), r.attachment)).join('') + `</ds:SignedInfo>`;
  const value = crypto.sign('sha256', Buffer.from(signedInfo, 'utf8'), cred.key).toString('base64');
  return `<ds:Signature xmlns:ds="${NS.ds}">${signedInfo}<ds:SignatureValue>${value}</ds:SignatureValue>${keyInfo}</ds:Signature>`;
}

/** The whole message, as the MIME body and its Content-Type header. */
export function buildSignedMessage(m: EbmsInput, cred: Credential, samlAssertion?: string | null) {
  const created = m.timestamp; const expires = new Date(Date.parse(m.timestamp) + 5 * 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const msg = messaging(m), bd = body(), ts = timestampEl(created, expires);
  let token: string; let keyInfo: string;
  if (samlAssertion) {
    const aid = (samlAssertion.match(/\sID="([^"]+)"/) || [])[1] || '';
    token = samlAssertion;
    keyInfo = `<ds:KeyInfo><wsse:SecurityTokenReference xmlns:wsse="${NS.wsse}"><wsse:KeyIdentifier ValueType="http://docs.oasis-open.org/wss/oasis-wss-saml-token-profile-1.1#SAMLID">${xmlEscape(aid)}</wsse:KeyIdentifier></wsse:SecurityTokenReference></ds:KeyInfo>`;
  } else {
    token = `<wsse:BinarySecurityToken xmlns:wsse="${NS.wsse}" xmlns:wsu="${NS.wsu}" EncodingType="${B64}" ValueType="${X509V3}" wsu:Id="cert">${cred.certDer.toString('base64')}</wsse:BinarySecurityToken>`;
    keyInfo = `<ds:KeyInfo><wsse:SecurityTokenReference xmlns:wsse="${NS.wsse}"><wsse:Reference URI="#cert" ValueType="${X509V3}"></wsse:Reference></wsse:SecurityTokenReference></ds:KeyInfo>`;
  }
  const signature = sign(cred, [
    { uri: '#ts', canonical: ts }, { uri: '#messaging', canonical: msg }, { uri: '#body', canonical: bd },
    ...m.parts.map((p) => ({ uri: `cid:${p.cid}`, canonical: Buffer.from(p.xml, 'utf8'), attachment: true })),
  ], keyInfo);
  const security = `<wsse:Security xmlns:wsse="${NS.wsse}" xmlns:s="${NS.s}" s:mustUnderstand="true">${ts}${token}${signature}</wsse:Security>`;
  const envelope = `<?xml version="1.0" encoding="UTF-8"?><s:Envelope xmlns:s="${NS.s}"><s:Header>${msg}${security}</s:Header>${bd}</s:Envelope>`;
  const boundary = `MIMEBoundary_${crypto.randomBytes(12).toString('hex')}`;
  const crlf = '\r\n';
  let mime = `--${boundary}${crlf}Content-Type: application/soap+xml; charset=UTF-8${crlf}Content-Transfer-Encoding: binary${crlf}Content-ID: <root.message@lgerp>${crlf}${crlf}${envelope}${crlf}`;
  for (const p of m.parts) mime += `--${boundary}${crlf}Content-Type: application/xml${crlf}Content-Transfer-Encoding: binary${crlf}Content-ID: <${p.cid}>${crlf}${crlf}${p.xml}${crlf}`;
  mime += `--${boundary}--${crlf}`;
  return { envelope, body: mime, contentType: `multipart/related; type="application/soap+xml"; boundary="${boundary}"; start="<root.message@lgerp>"; start-info="application/soap+xml"` };
}

/** The WS-Trust request to the ATO's security token service for a SAML
 *  assertion, signed with the machine credential. */
export function buildStsRequest(cred: Credential, appliesTo: string, timestamp: string) {
  const expires = new Date(Date.parse(timestamp) + 5 * 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const ts = timestampEl(timestamp, expires);
  const bd = `<s:Body xmlns:s="${NS.s}" xmlns:wsu="${NS.wsu}" wsu:Id="body"><wst:RequestSecurityToken xmlns:wst="${NS.wst}"><wst:TokenType>http://docs.oasis-open.org/wss/oasis-wss-saml-token-profile-1.1#SAMLV2.0</wst:TokenType><wst:RequestType>http://docs.oasis-open.org/ws-sx/ws-trust/200512/Issue</wst:RequestType><wsp:AppliesTo xmlns:wsp="http://schemas.xmlsoap.org/ws/2004/09/policy"><wsa:EndpointReference xmlns:wsa="${NS.wsa}"><wsa:Address>${xmlEscape(appliesTo)}</wsa:Address></wsa:EndpointReference></wsp:AppliesTo><wst:KeyType>http://docs.oasis-open.org/ws-sx/ws-trust/200512/PublicKey</wst:KeyType></wst:RequestSecurityToken></s:Body>`;
  const bst = `<wsse:BinarySecurityToken xmlns:wsse="${NS.wsse}" xmlns:wsu="${NS.wsu}" EncodingType="${B64}" ValueType="${X509V3}" wsu:Id="cert">${cred.certDer.toString('base64')}</wsse:BinarySecurityToken>`;
  const keyInfo = `<ds:KeyInfo><wsse:SecurityTokenReference xmlns:wsse="${NS.wsse}"><wsse:Reference URI="#cert" ValueType="${X509V3}"></wsse:Reference></wsse:SecurityTokenReference></ds:KeyInfo>`;
  const sig = sign(cred, [{ uri: '#ts', canonical: ts }, { uri: '#body', canonical: bd }], keyInfo);
  return `<?xml version="1.0" encoding="UTF-8"?><s:Envelope xmlns:s="${NS.s}"><s:Header><wsse:Security xmlns:wsse="${NS.wsse}" xmlns:s="${NS.s}" s:mustUnderstand="true">${ts}${bst}${sig}</wsse:Security></s:Header>${bd}</s:Envelope>`;
}
export function samlFromStsResponse(xml: string): string | null {
  return (xml.match(/<(?:saml2?|saml):Assertion\b[\s\S]*?<\/(?:saml2?|saml):Assertion>/) || [])[0] || null;
}

export type AtoAnswer = {
  outcome: 'received' | 'partial' | 'rejected' | 'unknown';
  receiptId: string | null;
  messages: Array<{ payrollId: string | null; code: string | null; severity: string | null; text: string }>;
};

/** What the ATO said: an ebMS3 receipt, ebMS3 errors, and the business
 *  response's event items (the per-record validation messages of the hybrid
 *  bulk pattern, which is how a partial rejection names the payees). */
export function parseAtoAnswer(text: string): AtoAnswer {
  const messages: AtoAnswer['messages'] = [];
  const tagv = (src: string, ...names: string[]) => { for (const n of names) { const m = src.match(new RegExp(`<(?:[\\w-]+:)?${n}\\b[^>]*>([\\s\\S]*?)</(?:[\\w-]+:)?${n}>`)); if (m) return m[1].replace(/<[^>]+>/g, '').trim(); } return null; };
  for (const m of text.matchAll(/<(?:[\w-]+:)?Error\b([^>]*)>([\s\S]*?)<\/(?:[\w-]+:)?Error>/g)) {
    const code = (m[1].match(/errorCode="([^"]+)"/) || [])[1] || null, sev = (m[1].match(/severity="([^"]+)"/) || [])[1] || null;
    messages.push({ payrollId: null, code, severity: sev, text: tagv(m[2], 'ErrorDetail', 'Description') || (m[1].match(/shortDescription="([^"]+)"/) || [])[1] || 'Error' });
  }
  for (const m of text.matchAll(/<(?:[\w-]+:)?EventItem\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?EventItem>/g)) {
    const b = m[1];
    const param = (b.match(/<(?:[\w-]+:)?Parameter\b[^>]*>[\s\S]*?(?:PayrollID|EmploymentPayrollNumberId|Payroll ID)[\s\S]*?<(?:[\w-]+:)?Value>([\s\S]*?)<\/(?:[\w-]+:)?Value>/i) || [])[1] || null;
    messages.push({ payrollId: param ? param.trim() : null, code: tagv(b, 'Error.Code', 'ErrorCode', 'Code'), severity: tagv(b, 'Severity', 'Event.Severity.Code'), text: tagv(b, 'Short.Description', 'ShortDescription', 'Detailed.Description', 'Description') || 'Message' });
  }
  const receipt = /<(?:[\w-]+:)?Receipt\b/.test(text);
  const receiptId = tagv(text, 'ReceiptID', 'Receipt.Identifier', 'ReceiptIdentifier') || (receipt ? (text.match(/<(?:[\w-]+:)?SignalMessage\b[\s\S]*?<(?:[\w-]+:)?MessageId>([\s\S]*?)<\/(?:[\w-]+:)?MessageId>/) || [])[1]?.trim() || null : null);
  const hasError = messages.some((x) => /^error$/i.test(x.severity || '') || /failure/i.test(x.severity || ''));
  const ebmsFailure = /<(?:[\w-]+:)?Error\b[^>]*severity="failure"/i.test(text);
  let outcome: AtoAnswer['outcome'] = 'unknown';
  if (ebmsFailure || (!receiptId && hasError)) outcome = 'rejected';
  else if (receiptId && hasError) outcome = 'partial';
  else if (receiptId) outcome = 'received';
  return { outcome, receiptId, messages };
}
