import { sep } from 'path';

/* =============================================================================
 * path-fence.ts — THE PIECES SHARED BY EVERY FENCE ROUND A PATH THE REQUEST NAMED.
 *
 * Two places in LGERP let an operator point the server at the filesystem:
 *
 *   • migration/document-source.ts  — the READ fence. A cutover manifest names
 *     files under a declared root and the server reads them.
 *   • records/export/export-destination.ts — the WRITE fence. An export writes a
 *     decrypted copy of the council's whole corpus into a declared root.
 *
 * They had a deny-list each, character for character the same, because the two
 * halves of the EDRMS work were written by different hands and neither owned the
 * other's file. That is precisely the copy that drifts: add `/var/lib/mysql` to
 * one of them and the WRITE side goes on permitting a directory the READ side
 * refuses — silently, and in the direction that destroys rather than discloses.
 * A test asserting "these two literals match" was holding it together; a shared
 * constant means there is nothing left for such a test to check.
 *
 * WHAT IS DELIBERATELY *NOT* HERE
 * -----------------------------------------------------------------------------
 * The fences themselves. Reading a path the request names is arbitrary file
 * read; writing one is arbitrary file write, which is strictly worse — a read
 * discloses, a write destroys. So the two policies differ, and must stay able to
 * differ: the import adds an extension allow-list and a per-file size ceiling
 * (nobody imports a database backup that was sitting in the scans folder), the
 * export adds a refusal to write into a folder that already holds files it did
 * not create (a root declared one level too high would otherwise scatter files
 * through a council's live filing structure). Collapsing them into one
 * "checkPath" would mean every future tightening of one silently loosening or
 * breaking the other.
 *
 * What is shared is only what is genuinely the same question: WHERE MAY A ROOT
 * BE, IS THIS PATH INSIDE THAT ROOT, and how a list of roots is spelled in an
 * environment variable.
 * ===========================================================================*/

/**
 * Places a declared root may never be, or be inside — for reading OR writing.
 *
 * Small on purpose: these are the directories where handing over a path hands
 * over the machine (/etc, /root, /proc, /sys, /dev, /boot, /run) or the database
 * itself (the PostgreSQL data directory). An administrator who types one of them
 * is refused with a sentence at the point of use rather than finding out
 * afterwards from the consequences.
 *
 * This is a floor, not the fence. It is what stops a mistyped root; the reason a
 * root cannot be chosen from a browser at all is that no deny-list is ever
 * complete.
 */
export const FORBIDDEN_ROOTS = ['/etc', '/root', '/proc', '/sys', '/dev', '/boot', '/run', '/var/lib/postgresql'];

/** The forbidden directory `p` is, or is inside — or undefined if it is none of
 *  them. Returns WHICH one so the caller can name it in the refusal; an
 *  administrator fixes a path faster when told what the machine objected to. */
export function forbiddenRoot(p: string): string | undefined {
  return FORBIDDEN_ROOTS.find((f) => p === f || p.startsWith(f + sep));
}

/**
 * Is `candidate` the root itself, or somewhere under it?
 *
 * Both callers apply this to REALPATHS, and that is the whole point: a symlink
 * is exactly a path that passes a textual containment check and then does not
 * contain, so this predicate is only worth anything after resolution.
 */
export function isInside(rootReal: string, candidate: string): boolean {
  return candidate === rootReal || candidate.startsWith(rootReal + sep);
}

/** Strictly BELOW the root — the root itself is not a file inside itself. Used
 *  where the answer must be a path the caller is about to write to. */
export function isBelow(rootReal: string, candidate: string): boolean {
  return candidate.startsWith(rootReal + sep);
}

/**
 * How MIGRATION_DOCUMENT_ROOTS and RECORDS_EXPORT_ROOTS spell a list of folders.
 *
 * `;` everywhere, and `:` as well on POSIX where a colon cannot begin a path —
 * Windows paths contain colons (`D:\scans`, `D:\edrms-export`), which is exactly
 * why `;` is the documented separator. One rule, so an administrator learns it
 * once and it means the same thing on both settings.
 */
export function splitDeclaredRoots(raw: string): string[] {
  const bySemi = raw.split(';').map((s) => s.trim()).filter(Boolean);
  if (bySemi.length > 1 || /^[A-Za-z]:[\\/]/.test(raw.trim())) return bySemi;
  return raw.split(/[;:]/).map((s) => s.trim()).filter(Boolean);
}
