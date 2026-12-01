import { Logger } from '@nestjs/common';
import { mkdir, readdir, realpath, stat } from 'fs/promises';
import { isAbsolute, resolve, sep } from 'path';
import { forbiddenRoot, isBelow, isInside, splitDeclaredRoots } from '../../common/path-fence';

/* =============================================================================
 * export-destination.ts — WHERE AN EXPORT IS ALLOWED TO WRITE, and nothing else.
 *
 * -----------------------------------------------------------------------------
 * 1. THIS IS document-source.ts POINTED THE OTHER WAY, AND THAT IS WORSE
 * -----------------------------------------------------------------------------
 * The document import reads a path the request names, which — said plainly — is
 * arbitrary file READ, and its header lists the four fences that make that
 * survivable: roots declared in the environment by whoever installs the system
 * (never typed on screen by whoever runs the load), declared roots still checked
 * against a deny-list, every path resolved AND REALPATHED so a symlink cannot
 * pass a textual containment check, and an extension allow-list.
 *
 * The export is the mirror image: the server WRITES a path the request names.
 * Arbitrary file write is strictly worse than arbitrary file read — a read
 * discloses, a write destroys — so the same four fences apply, plus a fifth that
 * only a writer needs:
 *
 *   (a) THE OPERATOR NEVER SUPPLIES A PATH. RECORDS_EXPORT_ROOTS lives in the
 *       environment file beside the database password. The browser picks a root
 *       BY ID from the published list. A folder that is not on the list cannot
 *       be named into existence, and with nothing declared the export refuses to
 *       start and says which setting an administrator has to change.
 *
 *   (b) A DECLARED ROOT IS STILL CHECKED against the same deny-list, because an
 *       administrator who types `/` or `/etc` has to find out at the point of
 *       use rather than afterwards.
 *
 *   (c) EVERY PATH IS RESOLVED AND REALPATHED before anything is written to it,
 *       and the realpath must still be inside the realpath of the root. A
 *       symlink is exactly a path that passes a textual containment check and
 *       then does not contain, so `resolve()` alone is decoration.
 *
 *   (d) THE EXPORT ID IS OURS. It is generated here, matched against a strict
 *       pattern on the way back in, and can never contain a separator, a dot
 *       segment or a drive letter — so `GET .../exports/../../etc` is not a
 *       traversal, it is a 400.
 *
 *   (e) AND THE ONE THE IMPORT SIDE DOES NOT NEED: A DESTINATION THAT ALREADY
 *       HOLDS SOMEBODY ELSE'S FILES IS REFUSED. An export folder is created by
 *       this code and carries a state file that proves it. If the folder exists,
 *       is not empty and has no state file, we do not know what is in it and we
 *       do not write into it — the alternative is an export that quietly
 *       overwrites a council's records share because a root was declared one
 *       level too high.
 *
 * -----------------------------------------------------------------------------
 * 2. THE DENY-LIST IS SHARED WITH THE IMPORT; THE POLICY IS NOT
 * -----------------------------------------------------------------------------
 * The deny-list, the containment test and the way a list of roots is spelled in
 * an environment variable come from common/path-fence.ts, which document-source
 * .ts uses too. They were a literal copy each for one release, held together by
 * a test that read both files and compared the two arrays; one constant means
 * there is no longer anything for such a test to compare, and no way for the
 * WRITE side to end up permitting a directory the READ side refuses.
 *
 * The FENCES stay separate, deliberately. Fence (e) below has no counterpart on
 * the import — an import that finds a stranger's files in the source folder
 * simply does not name them in its manifest — and the import's extension
 * allow-list and per-file size ceiling have no counterpart here, because what
 * this writes is what LGERP already holds. A single shared `checkPath()` would
 * mean every future tightening of one side quietly changing the other, which on
 * an arbitrary-file-write path is not a trade worth making for a few lines.
 * ===========================================================================*/

const log = new Logger('RecordsExportDestination');

/** Somewhere a council's whole document corpus may be written. */
export type ExportRoot = {
  /** What the browser names: `dst1`. Stable for a given environment. */
  id: string;
  /** The declared path, as typed by the administrator. */
  path: string;
  /** With symlinks resolved — what containment is actually judged on. */
  realPath: string | null;
  ok: boolean;
  detail: string;
};

/** The name of the state file this code writes into every export folder. It is
 *  what proves a folder is ours, and it is deliberately not part of the export's
 *  payload — EDRMS.md says so, so nobody feeds it to a loader. */
export const STATE_FILE = '_lgerp-export.json';

/**
 * An export id, and the ONLY shape one may have.
 *
 * Generated here so a caller never chooses it, and matched on the way back in so
 * a progress or failure request cannot walk out of the root with `..`. Lower
 * case, digits and single hyphens only: no separator, no dot, no colon, so it is
 * also a legal folder name on Windows, which is where a council will open it.
 */
export const EXPORT_ID_RE = /^export-[0-9]{8}-[0-9]{6}-[0-9a-f]{8}$/;

export function newExportId(now = new Date(), rand = ''): string {
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  const stamp = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
  const tail = (rand || Math.random().toString(16).slice(2)).replace(/[^0-9a-f]/g, '').padEnd(8, '0').slice(0, 8);
  return `export-${stamp}-${tail}`;
}

let cache: { raw: string; roots: ExportRoot[] } | null = null;

/**
 * The declared destinations, validated. Re-read whenever the variable changes
 * (in practice, at boot), so a test can start the API with a different set
 * without a restart dance.
 *
 * Touches the filesystem only to realpath and stat the roots themselves — this
 * is called by a screen.
 */
export async function exportRoots(): Promise<ExportRoot[]> {
  const raw = String(process.env.RECORDS_EXPORT_ROOTS ?? '').trim();
  if (cache && cache.raw === raw) return cache.roots;
  const out: ExportRoot[] = [];
  const declared = raw ? splitDeclaredRoots(raw) : [];
  for (let i = 0; i < declared.length; i++) {
    const p = declared[i];
    const id = `dst${i + 1}`;
    if (!isAbsolute(p)) { out.push({ id, path: p, realPath: null, ok: false, detail: 'An export destination must be an absolute path.' }); continue; }
    const norm = resolve(p);
    if (norm === sep || norm === '/') {
      out.push({ id, path: p, realPath: null, ok: false, detail: 'The whole filesystem is not an export destination. Name the folder the export should be written into.' });
      continue;
    }
    const forbidden = forbiddenRoot(norm);
    if (forbidden) { out.push({ id, path: p, realPath: null, ok: false, detail: `${forbidden} is a system directory and cannot be an export destination.` }); continue; }
    let real: string;
    try { real = await realpath(norm); } catch (e: any) {
      out.push({
        id, path: p, realPath: null, ok: false,
        detail: e?.code === 'ENOENT'
          ? 'That folder does not exist on this server. An export writes into a folder that is already there; it does not create the destination.'
          : `That folder could not be read (${e?.code || e?.message}).`,
      });
      continue;
    }
    // The REALPATH is checked too. A symlink at /srv/edrms-out pointing at /etc
    // is the entire reason the check happens after resolution rather than on the
    // text the administrator typed.
    const realForbidden = forbiddenRoot(real);
    if (real === sep || realForbidden) {
      out.push({ id, path: p, realPath: real, ok: false, detail: `That folder resolves to ${real}, which is a system directory and cannot be an export destination.` });
      continue;
    }
    try {
      const s = await stat(real);
      if (!s.isDirectory()) { out.push({ id, path: p, realPath: real, ok: false, detail: 'That path is a file, not a folder.' }); continue; }
    } catch (e: any) {
      out.push({ id, path: p, realPath: real, ok: false, detail: `That folder could not be read (${e?.code || e?.message}).` });
      continue;
    }
    out.push({ id, path: p, realPath: real, ok: true, detail: 'Ready. Each export is written into a new folder inside this one.' });
  }
  if (!cache || cache.raw !== raw) {
    if (out.length) log.log(`Records export destinations: ${out.map((s) => `${s.id}=${s.path}${s.ok ? '' : ' (UNUSABLE: ' + s.detail + ')'}`).join(', ')}`);
    cache = { raw, roots: out };
  }
  return out;
}

/** Forget the validated roots — used when a test changes the environment. */
export function resetExportRoots(): void { cache = null; }

/** Why an export cannot start at all. Distinct from a per-row failure: running
 *  it again produces the same answer, so it must never be retried. */
export class ExportRefusedError extends Error {}

/**
 * The root this export writes to. Refuses the WHOLE RUN — never a row — when
 * nothing is declared or the choice is not one of ours.
 */
export async function requireExportRoot(choice: string | null | undefined): Promise<ExportRoot & { realPath: string }> {
  const roots = await exportRoots();
  if (!roots.length) {
    throw new ExportRefusedError(
      'No export destination has been declared on this server, so there is nowhere for an export to be written. '
      + 'A destination is not typed on this screen on purpose: an export writes a decrypted copy of every document the council holds, '
      + 'and a path from a browser would make that arbitrary file write. The administrator who installed LGERP sets RECORDS_EXPORT_ROOTS '
      + 'in the environment file to the folder the export should land in — a folder on a drive with room for the whole corpus, that the '
      + 'records team can reach and that is NOT shared with anybody else — and restarts the API. Nothing else can point this at a folder.');
  }
  const want = String(choice ?? '').trim();
  const usable = roots.filter((r) => r.ok);
  const picked = want
    ? roots.find((r) => r.id === want) ?? roots.find((r) => resolve(r.path) === resolve(want))
    : (usable.length === 1 ? usable[0] : undefined);
  if (!picked) {
    throw new ExportRefusedError(want
      ? `"${want}" is not one of the export destinations this server has been given. Choose one of: ${roots.map((r) => `${r.id} (${r.path})`).join(', ')}.`
      : `Choose which folder this export is written into: ${roots.map((r) => `${r.id} (${r.path})`).join(', ')}.`);
  }
  if (!picked.ok || !picked.realPath) throw new ExportRefusedError(`The export destination ${picked.path} cannot be used: ${picked.detail}`);
  return picked as ExportRoot & { realPath: string };
}

/**
 * Create (or re-open) `<root>/<exportId>` and hand back its REALPATH.
 *
 * `expectExisting` distinguishes the two callers: a new run insists the folder
 * is either absent or one of ours and empty of anybody else's files; a resume
 * insists it is already ours. Both realpath the directory after creating it, so
 * a symlink planted at the destination between the check and the write is
 * caught by the containment test rather than followed.
 */
export async function openExportDir(rootReal: string, exportId: string, expectExisting: boolean): Promise<string> {
  if (!EXPORT_ID_RE.test(exportId)) throw new ExportRefusedError(`"${exportId}" is not an export id.`);
  const target = resolve(rootReal, exportId);
  // Textual containment first — cheap, and it catches a malformed id before
  // anything is created on disk. The realpath check below is what actually
  // decides, for the reason in the header.
  if (!isInside(rootReal, target)) {
    throw new ExportRefusedError('That export folder resolves outside the destination and was not written to.');
  }

  let existed = true;
  try {
    await stat(target);
  } catch (e: any) {
    if (e?.code !== 'ENOENT') throw new ExportRefusedError(`The export folder could not be read (${e?.code || e?.message}).`);
    existed = false;
  }

  if (existed) {
    const entries = await readdir(target).catch((e: any) => {
      throw new ExportRefusedError(`The export folder could not be read (${e?.code || e?.message}).`);
    });
    const ours = entries.includes(STATE_FILE);
    if (!ours && entries.length) {
      // THE FIFTH FENCE. We did not make this folder, so we do not know what is
      // in it, so we do not write over it. A destination declared one level too
      // high — the records share itself rather than a folder inside it — is
      // exactly how an export would otherwise start scattering files through a
      // council's live filing structure.
      throw new ExportRefusedError(
        `${target} already contains files that this export did not write. Nothing was written. `
        + 'An export only ever writes into a folder it created; choose a different destination, or move that folder aside.');
    }
    if (!ours && expectExisting) throw new ExportRefusedError('That export no longer exists in the destination folder.');
  } else {
    if (expectExisting) throw new ExportRefusedError('That export no longer exists in the destination folder.');
    await mkdir(target, { recursive: true }).catch((e: any) => {
      throw new ExportRefusedError(`The export folder could not be created (${e?.code || e?.message}).`);
    });
  }

  const real = await realpath(target).catch((e: any) => {
    throw new ExportRefusedError(`The export folder could not be resolved (${e?.code || e?.message}).`);
  });
  if (!isInside(rootReal, real)) {
    throw new ExportRefusedError(
      `The export folder resolves to ${real}, which is outside the destination folder. A link out of the destination is not followed.`);
  }
  return real;
}

/**
 * Resolve a path INSIDE an export folder, creating the directories on the way,
 * and refuse anything that ends up outside it.
 *
 * Called for every single file the export writes. `segments` have already been
 * sanitised by export-paths.ts; this is the second, independent check, because
 * "the sanitiser is correct" is an assumption and containment is a fact that can
 * be measured. The parent directory is realpathed AFTER it is created, so a
 * symlink somebody planted in the tree — including one the export itself was
 * tricked into creating — is caught here rather than followed.
 */
export async function resolveInsideExport(exportReal: string, segments: string[]): Promise<string> {
  if (!segments.length) throw new Error('resolveInsideExport needs at least one path segment');
  for (const s of segments) {
    if (!s || s === '.' || s === '..' || s.includes('/') || s.includes('\\') || s.includes('\0')) {
      throw new Error(`Refusing to write a path segment "${s}" — it is not a plain file or folder name.`);
    }
  }
  const full = resolve(exportReal, ...segments);
  if (!isBelow(exportReal, full)) {
    throw new Error('Refusing to write outside the export folder.');
  }
  const dir = full.slice(0, full.lastIndexOf(sep));
  await mkdir(dir, { recursive: true });
  const dirReal = await realpath(dir);
  if (!isInside(exportReal, dirReal)) {
    throw new Error(`Refusing to write to ${dirReal}, which is outside the export folder.`);
  }
  return dirReal + sep + segments[segments.length - 1];
}
