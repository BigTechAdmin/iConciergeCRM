/* =============================================================================
 * A CUSTOMER FROM A PASTED EMAIL (build 46, demo X3).
 *
 * An officer pastes an email from a resident into Ask iConcierge and asks for
 * a customer. The sender's name and address, and any phone number or postal
 * address in the signature, are read out of the text here, on the server, with
 * no AI and nothing sent anywhere. The assistant then opens Create Customer and
 * fills the boxes it can; the officer checks them and presses Save. Nothing is
 * created by the assistant itself.
 * ===========================================================================*/
export type EmailContact = { firstName: string | null; lastName: string | null; email: string | null; mobile: string | null; phone: string | null; address: string | null };

const SIGNOFF = /^(kind regards|regards|warm regards|best regards|many thanks|thanks|thank you|cheers|sincerely|yours sincerely|yours faithfully)[,.!]?\s*$/i;

export function looksLikeEmail(message: string): boolean {
  const m = String(message || '');
  const hasAddress = /[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+/.test(m);
  return hasAddress && (/^\s*(from|sent|to|subject)\s*:/im.test(m) || /\b(customer|contact)\b.*\bemail\b|\bemail\b.*\b(customer|contact)\b/i.test(m) || m.split('\n').some((l) => SIGNOFF.test(l.trim())));
}

export function contactFromEmail(message: string): EmailContact {
  const text = String(message || '').replace(/\r/g, '');
  const lines = text.split('\n').map((l) => l.trim());
  let name: string | null = null; let email: string | null = null;
  const from = text.match(/^\s*from\s*:\s*(?:"?([^"<\n]+?)"?\s*)?<?([^\s<>@]+@[^\s<>]+\.[^\s<>]+)>?/im);
  if (from) { name = from[1] ? from[1].trim() : null; email = from[2].toLowerCase(); }
  if (!email) { const e = text.match(/[^\s@<>:;,]+@[^\s@<>;,]+\.[^\s@<>;,]+/); email = e ? e[0].toLowerCase().replace(/[.)]+$/, '') : null; }
  if (!name) {
    const i = lines.findIndex((l) => SIGNOFF.test(l));
    if (i >= 0) { const n = lines.slice(i + 1).find((l) => l && /^\p{L}[\p{L}'’-]+(\s+\p{L}[\p{L}'’-]+){0,3}$/u.test(l)); if (n) name = n; }
  }
  if (name && /,/.test(name)) { const [last, first] = name.split(',').map((x) => x.trim()); name = `${first} ${last}`.trim(); }
  const parts = (name || '').split(/\s+/).filter(Boolean);
  const mob = text.match(/(?:\+?61\s?|0)4\d{2}[\s-]?\d{3}[\s-]?\d{3}/);
  const land = text.match(/\(?0[2378]\)?[\s-]?\d{4}[\s-]?\d{4}/);
  const addr = text.match(/\b\d{1,5}[A-Za-z]?\s+[A-Z][A-Za-z' -]+\s(?:Street|St|Road|Rd|Avenue|Ave|Drive|Dr|Lane|Ln|Place|Pl|Crescent|Cres|Court|Ct|Parade|Pde|Way|Close|Cl|Highway|Hwy|Terrace|Tce)\b[^\n]{0,60}?\b(?:NSW|VIC|QLD|SA|WA|TAS|NT|ACT)\b\s*\d{4}/);
  return {
    firstName: parts.length ? parts.slice(0, -1).join(' ') || parts[0] : null,
    lastName: parts.length > 1 ? parts[parts.length - 1] : null,
    email, mobile: mob ? mob[0].replace(/[\s-]/g, '') : null, phone: land ? land[0] : null, address: addr ? addr[0].replace(/\s+/g, ' ').trim() : null,
  };
}

/** The contact as the plain sentence the form filler reads ("first name is ..."). */
export function contactAsDetails(c: EmailContact): string {
  return [c.firstName && `first name is ${c.firstName}`, c.lastName && `last name is ${c.lastName}`, c.email && `email is ${c.email}`,
    c.mobile && `mobile is ${c.mobile}`, c.phone && `phone is ${c.phone}`, c.address && `address is ${c.address}`].filter(Boolean).join(', ');
}
