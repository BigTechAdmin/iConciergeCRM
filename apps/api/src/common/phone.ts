import { BadRequestException } from '@nestjs/common';

/* =============================================================================
 * AUSTRALIAN PHONE NUMBERS, IN THE FORM AN SMS GATEWAY TAKES (crm-2026-11-05c).
 *
 * Mobile and phone numbers were stored exactly as typed: "0408698939",
 * "0408 698 939", "+61408698939". The SMS gateway wants international form,
 * and the duplicate check compared raw digits, so the same mobile written two
 * ways was two different people. Every mobile and phone box now stores one
 * shape:
 *
 *   mobile   +61 408 698 939
 *   phone    +61 2 9391 7172      (area code, then eight digits)
 *            +61 1300 123 456     (13 / 1300 / 1800 numbers keep their shape)
 *
 * An overseas number written with its own + prefix is kept, digits only after
 * the plus. Anything else is refused with a sentence, not stored broken.
 * ========================================================================== */
export function formatAuPhone(raw: any, kind: 'mobile' | 'phone', label?: string): string | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  const plus = s.startsWith('+');
  let d = s.replace(/\D/g, '');
  const what = label || (kind === 'mobile' ? 'mobile number' : 'phone number');
  if (plus && !d.startsWith('61')) {
    if (d.length < 8 || d.length > 15) throw new BadRequestException(`That ${what} does not look complete. Check it and try again.`);
    return '+' + d;
  }
  if (d.startsWith('61')) d = d.slice(2);
  if (d.startsWith('0')) d = d.slice(1);
  if (kind === 'mobile') {
    if (!/^4\d{8}$/.test(d)) throw new BadRequestException(`An Australian ${what} is 10 digits starting 04, for example 0408 698 939.`);
    return `+61 ${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}`;
  }
  if (/^4\d{8}$/.test(d)) return `+61 ${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}`;
  if (/^1[38]00\d{6}$/.test(d)) return `+61 ${d.slice(0, 4)} ${d.slice(4, 7)} ${d.slice(7)}`;
  if (/^13\d{4}$/.test(d)) return `+61 ${d.slice(0, 2)} ${d.slice(2)}`;
  if (/^[2378]\d{8}$/.test(d)) return `+61 ${d.slice(0, 1)} ${d.slice(1, 5)} ${d.slice(5)}`;
  throw new BadRequestException(`An Australian ${what} is the area code and eight digits, for example 02 9391 7172.`);
}

/** The last nine digits, which is the part of an Australian number that does
 *  not depend on how it was written (0408..., 61408..., +61 408...). */
export function phoneKey(raw: any): string {
  const d = String(raw ?? '').replace(/\D/g, '');
  return d.length >= 9 ? d.slice(-9) : d;
}
