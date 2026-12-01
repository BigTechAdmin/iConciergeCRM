import { Logger } from '@nestjs/common';
import { mkdir, readFile, readdir, realpath, rename, stat, writeFile } from 'fs/promises';
import { isAbsolute, resolve, sep } from 'path';
import { forbiddenRoot, isBelow, isInside, splitDeclaredRoots } from '../common/path-fence';

/* =============================================================================
 * drop-destination.ts — WHERE THE EDRMS DROP IS ALLOWED TO WRITE, and nothing
 * else.
 *
 * -----------------------------------------------------------------------------
 * 1. THE SAME FENCE AS THE EXPORT, BECAUSE IT IS THE SAME DANGER
 * -----------------------------------------------------------------------------
 * records/export/export-destination.ts is the house pattern for "a path the
 * server writes to", and its header lists the five fences an arbitrary-file-WRITE
 * path needs: the operator never supplies a path (RECORDS_EXPORT_ROOTS is set in
 * the environment file and the browser picks a root BY ID), a declared root is
 * still checked against the shared deny-list, every path is resolved AND
 * realpathed before anything is written to it, the ids are ours and strictly
 * shaped, and a destination that already holds somebody else's files is refused.
 *
 * Every one of them applies here, for the same reasons, so they are not restated.
 * EDRMS_DROP_ROOTS is the drop side's spelling of the first, using the same
 * `;`-separated form as RECORDS_EXPORT_ROOTS so an administrator learns it once.
 * The deny-list, the containment test and the way a list of roots is spelled come
 * from common/path-fence.ts and are NOT duplicated — a second copy is exactly the
 * copy that drifts, and it drifts on the side that destroys rather than discloses.
 *
 * WHAT IS WORSE HERE THAN ON THE EXPORT, and is the reason this file exists at
 * all rather than the drop reusing openExportDir:
 *
 *   • An export is a folder LGERP creates, uses once and the council deletes. A
 *     drop root is a folder the COUNCIL already owns, that their EDRMS ingestion
 *     already watches, and that LGERP writes into for years.
 *   • An export runs when somebody presses a button and watches it. The drop
 *     writer runs unattended on a schedule.
 *   • And an export into the wrong folder is a mess on a disk. A drop into the
 *     wrong folder is a council's entire document corpus pushed through their
 *     EDRMS a second time — see the claim, below.
 *
 * -----------------------------------------------------------------------------
 * 2. THE CLAIM FILE — MIGRATION 0238's RULE 5, ON THE DISK RATHER THAN IN
 *    CONFIGURATION
 * -----------------------------------------------------------------------------
 * A test environment is a restored copy of production (0237), so it holds every
 * document the council has. Pointed at the live ingestion folder it would re-feed
 * the whole corpus through the council's EDRMS, and every one of those documents
 * would come back with a record number that LGERP's test database would happily
 * claim custody on.
 *
 * The check is on the FOLDER, deliberately, and that is the whole point of doing
 * it here rather than in `platform.edrms_drop_config`. The way this actually
 * happens is somebody copying the production environment file onto the test
 * machine — which copies the configuration, the root list and the root id along
 * with it. Configuration cannot catch a mistake whose mechanism is that the
 * configuration was copied. A file sitting in the folder can, because the folder
 * is the one thing the two installs genuinely share.
 *
 * There is NO override flag. An environment mismatch is not a thing an operator
 * should be able to press past at 4:55 on a Friday; a test environment that needs
 * a drop folder needs its OWN drop folder, which is one line in its own
 * environment file.
 * ===========================================================================*/

const log = new Logger('EdrmsDropDestination');

/** One folder a council's EDRMS ingestion watches, and that LGERP may write to. */
export type DropRoot = {
  /** What the browser names: `drop1`. Stable for a given environment. */
  id: string;
  /** The declared path, as typed by the administrator. */
  path: string;
  /** With symlinks resolved — what containment is actually judged on. */
  realPath: string | null;
  ok: boolean;
  detail: string;
  /** Whose folder this already is, when it has been claimed. Read on the way past
   *  so a screen can say "this folder belongs to the production environment"
   *  without a pass having to be attempted and refused first. */
  claim: DropClaim | null;
};

/**
 * WHICH INSTALL OWNS THIS FOLDER.
 *
 * `environment` is the answer to rule 5. `instanceKey` is the narrower question
 * underneath it: two installs can both be "production" and still be two different
 * databases — a council that stood a second LGERP up beside the first, or a
 * restored copy being run in parallel during a cutover. That is migration 0238's
 * `unknown_token` scenario caught a step earlier: the second writer's tokens would
 * come back on the first writer's return file, match nothing, and be recorded as
 * lines nobody can explain.
 *
 * `council`, `claimedAt` and `build` are not checked against anything. They are
 * here because the first question asked when this file refuses a run is "what
 * wrote this, and when", and a claim file that cannot answer it sends somebody
 * looking through logs on two machines.
 */
export type DropClaim = {
  environment: string;
  instanceKey: string;
  council: string | null;
  claimedAt: string;
  build: string | null;
};

/** The claim file's name, at the ROOT of the drop folder rather than inside the
 *  outbox — the outbox is what the council's ingestion watches, and a file in it
 *  that is not a document is a file their watcher has to be told to ignore. */
export const CLAIM_FILE = '_lgerp-drop.json';

let cache: { raw: string; roots: DropRoot[] } | null = null;

/**
 * The declared drop folders, validated. Re-read whenever the variable changes (in
 * practice, at boot), so a test can start the API with a different set without a
 * restart dance — the same caching-on-the-raw-string behaviour as `exportRoots()`.
 *
 * Touches the filesystem only to realpath and stat the roots themselves and to
 * read the claim file: this is called by a screen.
 */
export async function dropRoots(): Promise<DropRoot[]> {
  const raw = String(process.env.EDRMS_DROP_ROOTS ?? '').trim();
  if (cache && cache.raw === raw) return cache.roots;
  const out: DropRoot[] = [];
  const declared = raw ? splitDeclaredRoots(raw) : [];
  for (let i = 0; i < declared.length; i++) {
    const p = declared[i];
    const id = `drop${i + 1}`;
    const bad = (detail: string, real: string | null = null) =>
      out.push({ id, path: p, realPath: real, ok: false, detail, claim: null });

    if (!isAbsolute(p)) { bad('A drop folder must be an absolute path.'); continue; }
    const norm = resolve(p);
    if (norm === sep || norm === '/') {
      bad('The whole filesystem is not a drop folder. Name the folder your EDRMS ingestion watches.');
      continue;
    }
    const forbidden = forbiddenRoot(norm);
    if (forbidden) { bad(`${forbidden} is a system directory and cannot be a drop folder.`); continue; }

    let real: string;
    try { real = await realpath(norm); } catch (e: any) {
      bad(e?.code === 'ENOENT'
        // Deliberately NOT created. The drop root is the council's own ingestion
        // folder; a path that is not there is a typo, and creating it would make
        // a typo look like it worked while the real folder stayed empty.
        ? 'That folder does not exist on this server. The drop folder is the one your EDRMS ingestion already watches — LGERP writes into it, it does not create it.'
        : `That folder could not be read (${e?.code || e?.message}).`);
      continue;
    }
    // The REALPATH is checked too, for the reason export-destination.ts gives: a
    // symlink is exactly a path that passes a textual containment check and then
    // does not contain.
    const realForbidden = forbiddenRoot(real);
    if (real === sep || realForbidden) {
      bad(`That folder resolves to ${real}, which is a system directory and cannot be a drop folder.`, real);
      continue;
    }
    try {
      const s = await stat(real);
      if (!s.isDirectory()) { bad('That path is a file, not a folder.', real); continue; }
    } catch (e: any) {
      bad(`That folder could not be read (${e?.code || e?.message}).`, real);
      continue;
    }

    const claim = await readClaim(real);
    out.push({
      id, path: p, realPath: real, ok: true, claim,
      detail: claim
        ? `Claimed by the ${claim.environment} environment of LGERP on ${String(claim.claimedAt).slice(0, 10)}. Documents are written into outbox/ inside this folder.`
        : 'Ready. Documents are written into outbox/ inside this folder, and LGERP claims it on the first pass.',
    });
  }
  if (!cache || cache.raw !== raw) {
    if (out.length) log.log(`EDRMS drop folders: ${out.map((s) => `${s.id}=${s.path}${s.ok ? '' : ' (UNUSABLE: ' + s.detail + ')'}`).join(', ')}`);
    cache = { raw, roots: out };
  }
  return out;
}

/** Forget the validated roots — used when a test changes the environment. */
export function resetDropRoots(): void { cache = null; }

/**
 * Why a whole PASS cannot run.
 *
 * Never a per-row failure, and the distinction is load-bearing in both
 * directions. A refusal produces the same answer every time it is tried, so it
 * must not be retried — and migration 0238 makes `refused` a first-class batch
 * status precisely so that "this pass declined to run, and here is the sentence
 * saying why" lands on the same screen as the passes that wrote, instead of
 * disappearing into a log.
 */
export class DropRefusedError extends Error {}

/**
 * The root this pass writes to. Refuses the WHOLE RUN — never a row — when
 * nothing is declared or the choice is not one of ours.
 */
export async function requireDropRoot(choice: string | null | undefined): Promise<DropRoot & { realPath: string }> {
  const roots = await dropRoots();
  if (!roots.length) {
    throw new DropRefusedError(
      'No EDRMS drop folder has been declared on this server, so there is nowhere for documents to be written. '
      + 'The folder is not typed on this screen on purpose: this writer runs unattended on a schedule and writes decrypted '
      + 'copies of the council\'s documents, and a path from a browser would make that arbitrary file write. The administrator '
      + 'who installed LGERP sets EDRMS_DROP_ROOTS in the environment file to the folder the council\'s EDRMS ingestion already '
      + 'watches — separated by semicolons if there is more than one — and restarts the API. Nothing else can point this at a folder.');
  }
  const want = String(choice ?? '').trim();
  const usable = roots.filter((r) => r.ok);
  const picked = want
    ? roots.find((r) => r.id === want) ?? roots.find((r) => resolve(r.path) === resolve(want))
    : (usable.length === 1 ? usable[0] : undefined);
  if (!picked) {
    throw new DropRefusedError(want
      ? `"${want}" is not one of the drop folders this server has been given. Set the drop folder to one of: ${roots.map((r) => `${r.id} (${r.path})`).join(', ')}.`
      : `Choose which folder documents are written into: ${roots.map((r) => `${r.id} (${r.path})`).join(', ')}.`);
  }
  if (!picked.ok || !picked.realPath) throw new DropRefusedError(`The drop folder ${picked.path} cannot be used: ${picked.detail}`);
  return picked as DropRoot & { realPath: string };
}

/**
 * Who claims this folder, or null if nobody does.
 *
 * A claim file that is present and UNREADABLE is not "nobody": it is a claim we
 * cannot evaluate, and prepareDropRoot refuses on it. So a read failure and a
 * parse failure are told apart from a genuine absence, and only ENOENT is null.
 */
export async function readClaim(realRoot: string): Promise<DropClaim | null> {
  const file = resolve(realRoot, CLAIM_FILE);
  let raw: string;
  try {
    raw = await readFile(file, 'utf8');
  } catch (e: any) {
    if (e?.code === 'ENOENT') return null;
    throw new DropRefusedError(
      `${CLAIM_FILE} in the drop folder could not be read (${e?.code || e?.message}), so LGERP cannot tell which environment owns that folder. `
      + 'Nothing was written. Fix the permissions on that file, or move it aside if you are certain the folder is this system\'s.');
  }
  let parsed: any;
  try { parsed = JSON.parse(raw); } catch {
    throw new DropRefusedError(
      `${CLAIM_FILE} in the drop folder is not readable as JSON, so LGERP cannot tell which environment owns that folder. `
      + 'Nothing was written. That file is written by LGERP and should not be edited; move it aside if you are certain the folder is this system\'s.');
  }
  const s = (v: any) => (v == null ? '' : String(v));
  return {
    environment: s(parsed.environment),
    instanceKey: s(parsed.instanceKey),
    council: s(parsed.council) || null,
    claimedAt: s(parsed.claimedAt),
    build: s(parsed.build) || null,
  };
}

/** The four folders every pass writes through, as realpaths. */
export type DropFolders = {
  /** What the council's ingestion watches. Nothing half-written ever appears here. */
  outbox: string;
  /** Where bytes land, are fsynced and are read back before they are renamed into
   *  the outbox. Rule 2: a folder watcher fires on create, not on close. */
  staging: string;
  /** Where the EDRMS writes its return files. */
  returnDir: string;
  /** Where a return file is MOVED to after it has been read. Moved rather than
   *  deleted (rule 6), so a disagreement about what the EDRMS said can be settled
   *  by reading what the EDRMS actually sent. */
  processedDir: string;
};

/** Who is asking, for the claim. `council` and `build` are recorded on a new
 *  claim and never compared — see DropClaim. */
export type DropIdentity = {
  environment: string;
  instanceKey: string;
  council?: string | null;
  build?: string | null;
};

/**
 * Make the drop folder ready for a pass, and prove it is OURS to write into.
 *
 * The order below is the order it has to be in. Nothing is created until the
 * claim has been read and the outbox has been looked at, because creating
 * `outbox/`, `staging/` and `return/` inside a folder that turns out to belong to
 * somebody else is already writing into somebody else's folder — quietly, and in
 * the one place a records officer would never think to look for LGERP's
 * fingerprints.
 */
export async function prepareDropRoot(root: DropRoot & { realPath: string }, who: DropIdentity): Promise<DropFolders> {
  const rootReal = root.realPath;
  const environment = String(who.environment || '').trim().toLowerCase();
  const instanceKey = String(who.instanceKey || '').trim();
  if (!environment) throw new DropRefusedError('This instance could not say which environment it is, so it will not write into a shared ingestion folder.');
  if (!instanceKey) throw new DropRefusedError('This instance could not identify its own database, so it will not write into a shared ingestion folder.');

  const claim = await readClaim(rootReal);

  if (claim) {
    if (claim.environment && claim.environment.toLowerCase() !== environment) {
      // RULE 5. Named in both directions, because the person reading this has one
      // of two problems — the wrong folder on this machine, or the wrong
      // LGERP_ENVIRONMENT — and cannot tell which from "environment mismatch".
      throw new DropRefusedError(
        `This drop folder is claimed by the ${claim.environment} environment of LGERP and this is the ${environment} environment. `
        + `Nothing was written. A ${environment} environment holds a copy of production's documents, and writing them into the live `
        + 'ingestion folder would push the council\'s whole corpus through their EDRMS a second time — every document captured again, '
        + `every record number coming back against a copy. A ${environment} environment needs its own folder: declare a different one in `
        + 'EDRMS_DROP_ROOTS in this environment\'s configuration file, and point this council\'s EDRMS settings at it. '
        + 'There is no way to override this from a screen.');
    }
    if (claim.instanceKey && claim.instanceKey !== instanceKey) {
      // The same environment, a different database. Migration 0238's
      // `unknown_token` — the return file naming a token nobody issued — is what
      // this looks like once it has been running for a week, on whichever of the
      // two systems reads the return file second. Caught here instead, before
      // either of them has written a document.
      throw new DropRefusedError(
        'This drop folder is already claimed by a different LGERP database in the same environment, so a second LGERP appears to be '
        + 'writing into it. Nothing was written. Two systems writing into one ingestion folder means each of them sees return lines for '
        + 'documents it never sent, and neither can tell a rejection from somebody else\'s success. Give this system its own folder in '
        + `EDRMS_DROP_ROOTS, or — if this system has replaced the other one — delete ${CLAIM_FILE} from the drop folder once the other `
        + 'system has been stopped and its outbox has been ingested.');
    }
  } else {
    // FENCE (e), on the outbox rather than the root. The root itself is the
    // council's folder and may legitimately hold whatever they keep there; the
    // OUTBOX is the thing we write into, and an outbox that already holds files
    // nobody here wrote is either another system's or the same folder declared one
    // level too high. Either way we do not know what is in it.
    const outbox = resolve(rootReal, 'outbox');
    const existing = await readdir(outbox).catch((e: any) => {
      if (e?.code === 'ENOENT') return [] as string[];
      throw new DropRefusedError(`The outbox inside the drop folder could not be read (${e?.code || e?.message}). Nothing was written.`);
    });
    if (existing.length) {
      throw new DropRefusedError(
        `${outbox} already contains files that LGERP did not write, and the drop folder carries no claim saying it is this system's. `
        + 'Nothing was written. LGERP only writes into a drop folder it has claimed; point EDRMS_DROP_ROOTS at a folder made for this, '
        + 'or move those files aside once you know what they are.');
    }
  }

  const folders: DropFolders = {
    outbox: await ensureDir(rootReal, ['outbox']),
    staging: await ensureDir(rootReal, ['staging']),
    returnDir: await ensureDir(rootReal, ['return']),
    processedDir: await ensureDir(rootReal, ['return', 'processed']),
  };

  if (!claim) await writeClaim(rootReal, { environment, instanceKey, council: who.council ?? null, claimedAt: new Date().toISOString(), build: who.build ?? null });
  else if (!claim.instanceKey) {
    // A claim written by a build that did not record which database wrote it says
    // which ENVIRONMENT owns the folder and not which install. The environment
    // has already matched, so adopting it costs nothing and is the only move that
    // lets the check above answer the question on the next pass.
    await writeClaim(rootReal, { ...claim, instanceKey, claimedAt: claim.claimedAt || new Date().toISOString() });
  }

  return folders;
}

/** Create one folder under the root and prove, after creating it, that it is
 *  still under the root. Realpathed AFTER the mkdir for the reason
 *  export-destination.ts gives: a symlink planted at the destination between the
 *  check and the write is caught here rather than followed. */
async function ensureDir(rootReal: string, segments: string[]): Promise<string> {
  const target = resolve(rootReal, ...segments);
  if (!isBelow(rootReal, target)) throw new DropRefusedError('A drop folder resolves outside the declared root and was not written to.');
  await mkdir(target, { recursive: true }).catch((e: any) => {
    throw new DropRefusedError(`${segments.join('/')} could not be created inside the drop folder (${e?.code || e?.message}). Nothing was written.`);
  });
  const real = await realpath(target).catch((e: any) => {
    throw new DropRefusedError(`${segments.join('/')} inside the drop folder could not be resolved (${e?.code || e?.message}). Nothing was written.`);
  });
  if (!isInside(rootReal, real)) {
    throw new DropRefusedError(`${segments.join('/')} resolves to ${real}, which is outside the drop folder. A link out of the drop folder is not followed.`);
  }
  return real;
}

/** Written to a temporary name and renamed over the top. A half-written claim
 *  file is a folder whose owner cannot be established, which refuses every future
 *  pass — the one failure this file must not cause itself. */
async function writeClaim(rootReal: string, claim: DropClaim): Promise<void> {
  const tmp = resolve(rootReal, `${CLAIM_FILE}.tmp`);
  await writeFile(tmp, JSON.stringify(claim, null, 2), 'utf8').catch((e: any) => {
    throw new DropRefusedError(`The drop folder could not be claimed — ${CLAIM_FILE} could not be written (${e?.code || e?.message}). Nothing was written.`);
  });
  await rename(tmp, resolve(rootReal, CLAIM_FILE)).catch((e: any) => {
    throw new DropRefusedError(`The drop folder could not be claimed — ${CLAIM_FILE} could not be renamed into place (${e?.code || e?.message}). Nothing was written.`);
  });
}

/**
 * Resolve a path INSIDE one of the drop folders, creating the directories on the
 * way, and refuse anything that ends up outside it.
 *
 * Called for every single file a pass writes. The segments have already been
 * sanitised by the writer; this is the second, independent check, because "the
 * sanitiser is correct" is an assumption and containment is a fact that can be
 * measured. A register code and a container are free text an officer typed, and
 * `folder_layout = by_container` turns both of them into folder names.
 */
export async function resolveInsideDrop(root: string, segments: string[]): Promise<string> {
  if (!segments.length) throw new Error('resolveInsideDrop needs at least one path segment');
  for (const s of segments) {
    if (!s || s === '.' || s === '..' || s.includes('/') || s.includes('\\') || s.includes('\0')) {
      throw new Error(`Refusing to write a path segment "${s}" — it is not a plain file or folder name.`);
    }
  }
  const full = resolve(root, ...segments);
  if (!isBelow(root, full)) throw new Error('Refusing to write outside the drop folder.');
  const dir = full.slice(0, full.lastIndexOf(sep));
  await mkdir(dir, { recursive: true });
  const dirReal = await realpath(dir);
  if (!isInside(root, dirReal)) throw new Error(`Refusing to write to ${dirReal}, which is outside the drop folder.`);
  return dirReal + sep + segments[segments.length - 1];
}
