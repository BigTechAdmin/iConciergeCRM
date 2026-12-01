/* =============================================================================
 * SURVEY LOGIC (SRV-01, build 44)
 *
 * The rules a survey runs by, as plain functions with no database: which
 * questions show, which page comes next, how an earlier answer is piped into
 * later wording, and whether an answer is a valid answer to its question.
 *
 * The server is the authority. The public page and the resident app apply the
 * same rules to decide what to draw, but every page that comes back is checked
 * here again, so a respondent who skips a required question by editing the
 * page is told, and an answer to a question that should not have shown is
 * dropped rather than kept.
 * ===========================================================================*/

export const QTYPES = ['rating', 'nps', 'single', 'multi', 'matrix', 'ranking', 'text', 'date', 'file', 'location'] as const;
export type QType = typeof QTYPES[number];

export const QTYPE_LABEL: Record<QType, string> = {
  rating: 'Rating scale', nps: 'Net Promoter Score (0 to 10)', single: 'Single choice', multi: 'Multiple choice',
  matrix: 'Matrix (grid)', ranking: 'Ranking', text: 'Free text', date: 'Date', file: 'File upload', location: 'Location pin',
};

export type Cond = { q: string; op: 'eq' | 'ne' | 'lt' | 'gt' | 'lte' | 'gte' | 'includes' | 'answered' | 'not_answered'; value?: any };
export type CondGroup = { all?: Cond[]; any?: Cond[] } | null | undefined;
export type SkipRule = { when: CondGroup; goto: string };

export type LogicQuestion = {
  id: string; code: string; pageId: string; qtype: QType; prompt: string; required: boolean;
  options: string[]; matrixRows: string[]; scaleMax: number | null; showIf: CondGroup;
};
export type LogicPage = { id: string; seq: number; skipRules: SkipRule[] };
export type Answers = Record<string, any>;

const isBlank = (v: any) => v === undefined || v === null || (typeof v === 'string' && !v.trim())
  || (Array.isArray(v) && !v.length) || (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length);

export function condHolds(c: Cond, answers: Answers): boolean {
  const v = answers[c.q];
  switch (c.op) {
    case 'answered': return !isBlank(v);
    case 'not_answered': return isBlank(v);
    case 'includes': return Array.isArray(v) ? v.map(String).includes(String(c.value)) : String(v ?? '') === String(c.value);
    case 'eq': return Array.isArray(v) ? v.map(String).includes(String(c.value)) : String(v ?? '') === String(c.value ?? '');
    case 'ne': return Array.isArray(v) ? !v.map(String).includes(String(c.value)) : String(v ?? '') !== String(c.value ?? '');
    default: {
      if (isBlank(v)) return false;
      const a = Number(v); const b = Number(c.value);
      if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
      return c.op === 'lt' ? a < b : c.op === 'gt' ? a > b : c.op === 'lte' ? a <= b : a >= b;
    }
  }
}

export function groupHolds(g: CondGroup, answers: Answers): boolean {
  if (!g) return true;
  const all = Array.isArray(g.all) ? g.all : [];
  const any = Array.isArray(g.any) ? g.any : [];
  if (!all.length && !any.length) return true;
  return all.every((c) => condHolds(c, answers)) && (!any.length || any.some((c) => condHolds(c, answers)));
}

export const visible = (q: LogicQuestion, answers: Answers) => groupHolds(q.showIf, answers);

/** The page after `currentId`, or null at the end. Skip rules first, in order. */
export function nextPage(pages: LogicPage[], currentId: string | null, answers: Answers): string | null {
  const sorted = [...pages].sort((a, b) => a.seq - b.seq);
  if (!sorted.length) return null;
  if (!currentId) return sorted[0].id;
  const i = sorted.findIndex((p) => p.id === currentId);
  if (i < 0) return sorted[0].id;
  for (const r of sorted[i].skipRules || []) {
    if (r && r.goto && groupHolds(r.when, answers)) {
      if (r.goto === 'end') return null;
      if (sorted.some((p) => p.id === r.goto)) return r.goto;
    }
  }
  return sorted[i + 1]?.id || null;
}

/** The pages a respondent actually walks through, given their answers so far. */
export function pathThrough(pages: LogicPage[], answers: Answers): string[] {
  const out: string[] = []; let at = nextPage(pages, null, answers);
  while (at && !out.includes(at)) { out.push(at); at = nextPage(pages, at, answers); }
  return out;
}

/** The words an answer reads as, for piping into later questions. */
export function answerText(q: Pick<LogicQuestion, 'qtype'> | undefined, v: any): string {
  if (isBlank(v)) return '';
  if (Array.isArray(v)) return v.map(String).join(', ');
  if (q?.qtype === 'location' && typeof v === 'object') return String(v.address || (v.lat != null ? `${Number(v.lat).toFixed(5)}, ${Number(v.lng).toFixed(5)}` : ''));
  if (q?.qtype === 'file' && typeof v === 'object') return String(v.name || 'a file');
  if (q?.qtype === 'matrix' && typeof v === 'object') return Object.entries(v).map(([k, x]) => `${k}: ${x}`).join('; ');
  return String(v);
}

/** Replace {{code}} with the respondent's earlier answer, or nothing. */
export function pipe(text: string | null | undefined, answers: Answers, byCode: Record<string, Pick<LogicQuestion, 'qtype'>>): string {
  return String(text ?? '').replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (_m, code) => answerText(byCode[code], answers[code]) || '');
}

/** Null when the answer is acceptable, otherwise the sentence to show. */
export function checkAnswer(q: LogicQuestion, v: any): string | null {
  if (isBlank(v)) return q.required ? 'This question needs an answer.' : null;
  switch (q.qtype) {
    case 'rating': { const n = Number(v); const max = q.scaleMax || 5; return Number.isInteger(n) && n >= 1 && n <= max ? null : `Choose a number from 1 to ${max}.`; }
    case 'nps': { const n = Number(v); return Number.isInteger(n) && n >= 0 && n <= 10 ? null : 'Choose a number from 0 to 10.'; }
    case 'single': return q.options.includes(String(v)) ? null : 'Choose one of the answers listed.';
    case 'multi': return Array.isArray(v) && v.every((x) => q.options.includes(String(x))) ? null : 'Choose from the answers listed.';
    case 'ranking': return Array.isArray(v) && v.length === q.options.length && q.options.every((o) => v.map(String).includes(o)) ? null : 'Put every item in order.';
    case 'matrix': {
      if (typeof v !== 'object' || Array.isArray(v)) return 'Answer each row.';
      for (const [row, col] of Object.entries(v)) if (!q.matrixRows.includes(row) || !q.options.includes(String(col))) return 'Answer each row from the columns given.';
      if (q.required && q.matrixRows.some((r) => isBlank((v as any)[r]))) return 'Answer every row.';
      return null;
    }
    case 'text': return String(v).length > 5000 ? 'Keep the answer under 5,000 characters.' : null;
    case 'date': return /^\d{4}-\d{2}-\d{2}$/.test(String(v)) && !Number.isNaN(Date.parse(String(v))) ? null : 'Enter a date as day, month and year.';
    case 'location': {
      if (typeof v !== 'object') return 'Give a location.';
      const hasPoint = v.lat != null && v.lng != null;
      if (hasPoint) { const la = Number(v.lat); const ln = Number(v.lng); if (!(la >= -90 && la <= 90 && ln >= -180 && ln <= 180)) return 'That location is not a point on the map.'; }
      return hasPoint || String(v.address || '').trim() ? null : 'Give a location: use your device position or type the address.';
    }
    case 'file': {
      if (typeof v !== 'object') return 'Attach a file.';
      if (v.keep === true) return null;
      if (!['image/png', 'image/jpeg', 'application/pdf'].includes(String(v.type))) return 'Attach a photo (PNG or JPEG) or a PDF.';
      const bytes = Math.floor(String(v.dataBase64 || '').length * 3 / 4);
      return bytes > 0 && bytes <= 5 * 1024 * 1024 ? null : 'Attach a file of up to 5 MB.';
    }
    default: return null;
  }
}

/** The NPS of a set of 0 to 10 scores: per cent promoters less per cent detractors. */
export function nps(scores: number[]): number | null {
  const s = scores.filter((n) => Number.isFinite(n));
  if (!s.length) return null;
  const pro = s.filter((n) => n >= 9).length; const det = s.filter((n) => n <= 6).length;
  return Math.round(((pro - det) / s.length) * 100);
}
