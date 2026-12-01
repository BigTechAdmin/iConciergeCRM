/* =============================================================================
 * A line diff between two versions of a report.
 *
 * §6.2 asks for "a visible diff between any two versions" — ANY two, not
 * consecutive ones. That single word decides the whole design: a stored chain of
 * per-save deltas can only answer "what changed at step n", so versions are kept
 * as whole snapshots (property.gov_report_version.snapshot) and the difference
 * between two of them is computed here, on demand.
 *
 * DEPENDENCY-FREE ON PURPOSE. This product installs on a council PC with no
 * internet; there is no npm diff library and there is not going to be one. What
 * follows is Myers' longest-common-subsequence over LINES, which is what every
 * such library is underneath, in about sixty lines.
 *
 * The quadratic table is bounded (MAX_LINES) because a diff is a reading aid: a
 * report section that is ten thousand lines long is not a report, and grinding
 * an O(n²) table over it would take the request thread with it. Past the bound
 * the section reports "changed" without a line-by-line breakdown, which is
 * honest and cheap.
 * ===========================================================================*/

export type DiffOp = 'same' | 'added' | 'removed';
export type DiffLine = { op: DiffOp; text: string };
export type SectionDiff = {
  code: string;
  heading: string;
  status: 'unchanged' | 'changed' | 'added' | 'removed';
  addedLines: number;
  removedLines: number;
  /** Omitted when the section is unchanged, or too large to line up. */
  lines?: DiffLine[];
  note?: string;
};
export type ReportDiff = {
  from: number;
  to: number;
  titleChanged: boolean;
  fromTitle: string;
  toTitle: string;
  confidentialityChanged: boolean;
  sections: SectionDiff[];
  totals: { added: number; removed: number; sectionsChanged: number };
};

const MAX_LINES = 4000;

/** Split a body into comparable lines. HTML block tags become line breaks so an
 *  HTML-authored section diffs paragraph by paragraph rather than as one line. */
export function toLines(body: string | null | undefined): string[] {
  const text = String(body ?? '')
    .replace(/<\s*br\s*\/?\s*>/gi, '\n')
    .replace(/<\s*\/\s*(p|div|li|h[1-6]|tr)\s*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\r\n?/g, '\n');
  return text.split('\n').map((l) => l.trim()).filter((l, i, arr) => l.length > 0 || (i > 0 && arr[i - 1].length > 0));
}

/** The LCS table, then walked back to a script of same/added/removed lines. */
export function diffLines(a: string[], b: string[]): DiffLine[] {
  const n = a.length, m = b.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const out: DiffLine[] = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { out.push({ op: 'same', text: a[i] }); i++; j++; }
    else if (lcs[i + 1][j] >= lcs[i][j + 1]) { out.push({ op: 'removed', text: a[i] }); i++; }
    else { out.push({ op: 'added', text: b[j] }); j++; }
  }
  while (i < n) out.push({ op: 'removed', text: a[i++] });
  while (j < m) out.push({ op: 'added', text: b[j++] });
  return out;
}

type Snapshot = {
  title?: string;
  isConfidential?: boolean;
  sections?: Array<{ code: string; heading: string; body: string; sortOrder?: number }>;
};

/**
 * Diff two report snapshots. Sections are matched by CODE, not by position, so
 * inserting a section in the middle does not report every section below it as
 * rewritten — which is the failure that makes a naive diff useless to a reviewer.
 */
export function diffSnapshots(fromNo: number, from: Snapshot, toNo: number, to: Snapshot): ReportDiff {
  const fromSections = new Map((from.sections || []).map((s) => [s.code, s]));
  const toSections = new Map((to.sections || []).map((s) => [s.code, s]));
  const codes: string[] = [];
  for (const s of to.sections || []) codes.push(s.code);
  for (const s of from.sections || []) if (!toSections.has(s.code)) codes.push(s.code);

  const sections: SectionDiff[] = [];
  let added = 0, removed = 0, changed = 0;
  for (const code of codes) {
    const a = fromSections.get(code);
    const b = toSections.get(code);
    const heading = b?.heading || a?.heading || code;
    if (!a && b) {
      const lines = toLines(b.body);
      added += lines.length; changed++;
      sections.push({ code, heading, status: 'added', addedLines: lines.length, removedLines: 0,
        lines: lines.map((text) => ({ op: 'added' as DiffOp, text })) });
      continue;
    }
    if (a && !b) {
      const lines = toLines(a.body);
      removed += lines.length; changed++;
      sections.push({ code, heading, status: 'removed', addedLines: 0, removedLines: lines.length,
        lines: lines.map((text) => ({ op: 'removed' as DiffOp, text })) });
      continue;
    }
    const la = toLines(a!.body), lb = toLines(b!.body);
    if (la.join('\n') === lb.join('\n')) {
      sections.push({ code, heading, status: 'unchanged', addedLines: 0, removedLines: 0 });
      continue;
    }
    changed++;
    if (la.length > MAX_LINES || lb.length > MAX_LINES) {
      sections.push({ code, heading, status: 'changed', addedLines: 0, removedLines: 0,
        note: `This section is too long (${Math.max(la.length, lb.length)} lines) to line up here; it did change.` });
      continue;
    }
    const lines = diffLines(la, lb);
    const a2 = lines.filter((l) => l.op === 'added').length;
    const r2 = lines.filter((l) => l.op === 'removed').length;
    added += a2; removed += r2;
    sections.push({ code, heading, status: 'changed', addedLines: a2, removedLines: r2, lines });
  }

  return {
    from: fromNo, to: toNo,
    fromTitle: String(from.title ?? ''), toTitle: String(to.title ?? ''),
    titleChanged: String(from.title ?? '') !== String(to.title ?? ''),
    confidentialityChanged: Boolean(from.isConfidential) !== Boolean(to.isConfidential),
    sections,
    totals: { added, removed, sectionsChanged: changed },
  };
}
