import { BadRequestException } from '@nestjs/common';

/* Shared vocabulary for IT Service Management (build 41). */
export type RecordType = 'incident' | 'service_request' | 'problem' | 'change' | 'release';
export const RECORD_TYPES: RecordType[] = ['incident', 'service_request', 'problem', 'change', 'release'];
export const TYPE_META: Record<RecordType, { prefix: string; seq: string; initial: string; label: string; plural: string }> = {
  incident: { prefix: 'INC-', seq: 'seq_itsm_incident', initial: 'new', label: 'Incident', plural: 'Incidents' },
  service_request: { prefix: 'REQ-', seq: 'seq_itsm_request', initial: 'new', label: 'Service request', plural: 'Service requests' },
  problem: { prefix: 'PRB-', seq: 'seq_itsm_problem', initial: 'new', label: 'Problem', plural: 'Problems' },
  change: { prefix: 'CHG-', seq: 'seq_itsm_change', initial: 'draft', label: 'Change', plural: 'Changes' },
  release: { prefix: 'REL-', seq: 'seq_itsm_release', initial: 'planned', label: 'Release', plural: 'Releases' },
};
export const PRIORITY_LABEL: Record<number, string> = { 1: 'P1 Critical', 2: 'P2 High', 3: 'P3 Medium', 4: 'P4 Low' };
export const LEVEL_LABEL: Record<number, string> = { 1: 'High', 2: 'Medium', 3: 'Low' };
export const RELATIONSHIPS: Record<string, { label: string; reverse: string; from?: RecordType[]; to?: RecordType[] }> = {
  related: { label: 'Related to', reverse: 'Related to' },
  duplicate_of: { label: 'Duplicate of', reverse: 'Has duplicate' },
  caused_by: { label: 'Caused by problem', reverse: 'Causes incident', from: ['incident'], to: ['problem'] },
  fixed_by: { label: 'Fixed by change', reverse: 'Fixes', from: ['incident', 'problem'], to: ['change'] },
  released_in: { label: 'Released in', reverse: 'Includes change', from: ['change'], to: ['release'] },
};
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function recordType(v: any): RecordType {
  const t = String(v || '') as RecordType;
  if (!RECORD_TYPES.includes(t)) throw new BadRequestException('The record type is an incident, service request, problem, change or release.');
  return t;
}
export function level(v: any, what: string): number {
  const n = Number(v);
  if (![1, 2, 3].includes(n)) throw new BadRequestException(`${what} is high (1), medium (2) or low (3).`);
  return n;
}
export function uuidOrNull(v: any, what: string): string | null {
  if (v === undefined || v === null || v === '') return null;
  if (!UUID.test(String(v))) throw new BadRequestException(`${what} is not recognised.`);
  return String(v);
}
export function text(v: any, max = 4000): string | null {
  const s = v === undefined || v === null ? '' : String(v).trim();
  return s ? s.slice(0, max) : null;
}
export type Actor = { id: string | null; permissions: string[]; displayName?: string | null };
