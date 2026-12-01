import { BadRequestException } from '@nestjs/common';
import { hasPermission } from '../auth/auth.decorators';

/* Shared vocabulary for community grants the council gives (build 42). */
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export type Actor = { id: string | null; permissions: string[]; displayName?: string | null };
export const can = (a: Actor | null | undefined, p: string) => hasPermission(a?.permissions || [], p);
import { round2 } from '../common/money';
export { round2 };
export const money = (n: any) => `$${round2(n).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export function text(v: any, max = 4000): string | null {
  const s = v === undefined || v === null ? '' : String(v).trim();
  return s ? s.slice(0, max) : null;
}
export function uuidOrNull(v: any, what: string): string | null {
  if (v === undefined || v === null || v === '') return null;
  if (!UUID.test(String(v))) throw new BadRequestException(`${what} is not recognised.`);
  return String(v);
}
export function amount(v: any, what: string, allowZero = false): number {
  const n = round2(v);
  if (!Number.isFinite(n) || n < 0 || (!allowZero && n === 0)) throw new BadRequestException(`${what} must be an amount in dollars${allowZero ? '' : ' above zero'}.`);
  return n;
}
export function dateOrNull(v: any, what: string): string | null {
  if (v === undefined || v === null || v === '') return null;
  const s = String(v).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new BadRequestException(`${what} must be a date.`);
  return s;
}

/** The status a round really has right now: a published round opens and closes by its own dates. */
export function roundStatus(r: { status: string; opens_at: any; closes_at: any }, now = new Date()): string {
  if (!['scheduled', 'open', 'closed'].includes(r.status)) return r.status;
  const o = r.opens_at ? new Date(r.opens_at) : null, c = r.closes_at ? new Date(r.closes_at) : null;
  if (o && now < o) return 'scheduled';
  if (c && now >= c) return 'closed';
  return 'open';
}

export const ROUND_STATUS_LABEL: Record<string, string> = {
  draft: 'Draft', scheduled: 'Opens soon', open: 'Open', closed: 'Closed', assessing: 'Being assessed', decided: 'Decided', finalised: 'Finalised', cancelled: 'Cancelled',
};
export const APP_STATUS_LABEL: Record<string, string> = {
  draft: 'Draft (not sent)', submitted: 'Submitted', withdrawn: 'Withdrawn', ineligible: 'Not eligible', eligible: 'Eligible', in_assessment: 'Being assessed',
  assessed: 'Assessed', recommended: 'Recommended', not_recommended: 'Not recommended', approved: 'Approved', declined: 'Not funded', awarded: 'Funded', completed: 'Completed',
};
export const DOC_TYPES: Record<string, string> = {
  incorporation: 'Certificate of incorporation', insurance: 'Public liability insurance', quote: 'Quote', budget: 'Project budget', other: 'Other document',
  receipt: 'Receipt or invoice paid', report: 'Report or photographs',
};
