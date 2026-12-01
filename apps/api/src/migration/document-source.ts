import { BadRequestException } from '@nestjs/common';
import { Logger } from '@nestjs/common';
import { open, realpath, stat } from 'fs/promises';
import { isAbsolute, resolve, sep } from 'path';
import { forbiddenRoot, isInside, splitDeclaredRoots } from '../common/path-fence';
import { LoadRefusedError } from './loader.types';

/* =============================================================================
 * document-source.ts — WHERE A COUNCIL'S DOCUMENTS COME FROM, and the fence
 * around it.
 *
 * -----------------------------------------------------------------------------
 * 1. WHY THE FILES ARE NOT UPLOADED
 * -----------------------------------------------------------------------------
 * Every other dataset arrives by upload: raw CSV in 4 MB slices, a batch id, a
 * worker draining it. That is right for rows, and it is right precisely BECAUSE
 * a council's largest register is thirty megabytes of text.
 *
 * The document set is not. A council of 40,000 properties has somewhere between
 * fifty gigabytes and a terabyte of scanned material — s10.7 certificates, DA
 * files, correspondence, property photographs, hardship applications, decades of
 * rate-notice copies. Pushing that through a browser means, at four megabytes a
 * request, somewhere north of fifty thousand HTTP round trips that must all
 * succeed while a tab stays open on a council PC. It is not slow; it is a plan
 * that does not finish.
 *
 * What a council actually HAS, in every case I have seen, is one of two things:
 *
 *   • a folder tree on a file server — `\\fileserv\records\Property\...` — with
 *     the filing structure the records officers built over twenty years, or
 *   • an export from the old system: a directory of files plus an index CSV
 *     naming each file and what it is attached to.
 *
 * Those are the same thing with and without an index. So the design is:
 *
 *   THE MANIFEST IS UPLOADED. THE FILES ARE NOT.
 *
 * The manifest is an ordinary CSV that goes through the ordinary loader seam —
 * chunked upload, ledger, natural key, dry run, per-row errors, re-run, revert.
 * It names each file by a path RELATIVE TO A DECLARED SOURCE FOLDER that the API
 * process can already read. The bytes never cross the wire.
 *
 * -----------------------------------------------------------------------------
 * 2. THAT MAKES THIS A FILE-READ PRIMITIVE, SO IT IS FENCED IN THREE PLACES
 * -----------------------------------------------------------------------------
 * "The server reads a path the request names" is, said plainly, arbitrary file
 * read. Every one of the following is load-bearing; none of them is sufficient
 * alone.
 *
 *   (a) THE OPERATOR NEVER SUPPLIES A PATH TO A ROOT. The roots live in
 *       MIGRATION_DOCUMENT_ROOTS, in the environment file, beside the database
 *       password — set by whoever installs the system, not by whoever runs the
 *       import. A `migration.run` holder chooses from the declared list by id;
 *       a root that is not on the list cannot be named into existence, and with
 *       nothing declared the dataset refuses to load at all and says so.
 *
 *       This is the whole difference between "an officer can import the scans
 *       the administrator put on the share" and "an officer can read any file
 *       the API user can read". `migration.run` is a cutover permission; it is
 *       not root on the machine.
 *
 *   (b) A DECLARED ROOT IS STILL CHECKED. '/' is refused, and so is anything
 *       inside the small list of places that would hand over the machine or the
 *       database (/etc, /root, /proc, /sys, /dev, /boot, the PostgreSQL data
 *       directory). An administrator who types the wrong thing is told at the
 *       point of use rather than discovering it afterwards.
 *
 *       That list, and the containment test, live in common/path-fence.ts
 *       because the records EXPORT fences a declared root the same way — see
 *       records/export/export-destination.ts. Only those pieces are shared: the
 *       two policies are not the same function and are not meant to converge.
 *       Reading a path the request names is arbitrary file read; writing one is
 *       worse, and the write side carries fences (notably: never write into a
 *       folder somebody else's files are already in) that an import has no use
 *       for.
 *
 *   (c) EVERY ROW'S PATH IS RESOLVED AND RE-CHECKED. Absolute paths, Windows
 *       drive letters, UNC paths, NUL bytes and any `..` segment are refused
 *       outright. What survives is joined to the root, resolved, and then
 *       REALPATHED — which is what defeats a symlink, because a symlink is
 *       exactly a path that passes a textual containment check and then does not
 *       contain. The realpath must still be inside the realpath of the root. The
 *       file is then opened BY ITS REALPATH and fstat'ed, so what is read is the
 *       thing that was checked and it must be a regular file.
 *
 *   (d) AN EXTENSION ALLOW-LIST, which is not about tidiness. If a root is ever
 *       declared too broadly, the difference between "the scans came across" and
 *       "the private keys came across" is this list. A document set is PDFs,
 *       TIFFs, photographs and office files; nothing else is imported, whatever
 *       the manifest says.
 *
 * Every refusal above is a PER-ROW error with the reason, not a crash and not a
 * silent skip — a council's export index routinely names files that were deleted
 * in 2011, and one bad line must not stop the other four hundred thousand.
 * ===========================================================================*/

const log = new Logger('DocumentSource');

/** One folder the administrator has declared as importable. */
export type DocumentSource = {
  /** What the manifest's batch options name: `src1`. Stable for a given env. */
  id: string;
  /** The declared path, as typed. */
  path: string;
  /** The path with symlinks resolved — what containment is actually judged on. */
  realPath: string | null;
  /** Is it there, and is it a directory we can read? */
  ok: boolean;
  detail: string;
};

/** The biggest single file this will import. A scanned DA can be very large;
 *  something far past this is a mis-indexed video or a database backup that
 *  happened to be sitting in the scans folder. */
export const MAX_DOCUMENT_BYTES = Number(process.env.MIGRATION_DOCUMENT_MAX_BYTES ?? 64 * 1024 * 1024);

/** How many files are read, hashed, sealed and written AT ONCE.
 *
 *  This load is I/O-bound, not CPU-bound, which is the opposite of every other
 *  loader — the row path's whole trick is one set-based statement per thousand
 *  rows, and there is no such trick for bytes. Concurrency is the only lever,
 *  and it is bounded twice: by count, and by BYTES IN FLIGHT, because six
 *  concurrent 64 MB TIFFs is 384 MB of live buffers and a council's application
 *  server is not generously provisioned. */
export const DOCUMENT_CONCURRENCY = Math.max(1, Number(process.env.MIGRATION_DOCUMENT_CONCURRENCY ?? 6));
export const DOCUMENT_BYTES_IN_FLIGHT = Number(process.env.MIGRATION_DOCUMENT_BYTES_IN_FLIGHT ?? 96 * 1024 * 1024);

/**
 * What a document set is made of. Extensions rather than declared content types,
 * because the manifest's content type is whatever the old system wrote in a
 * column and the file on disk is the truth.
 */
export const DOCUMENT_TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  tif: 'image/tiff', tiff: 'image/tiff',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', jpe: 'image/jpeg',
  png: 'image/png', gif: 'image/gif', bmp: 'image/bmp', heic: 'image/heic', webp: 'image/webp',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  rtf: 'application/rtf',
  txt: 'text/plain', csv: 'text/csv',
  msg: 'application/vnd.ms-outlook', eml: 'message/rfc822',
};

export const DOCUMENT_EXTENSIONS = Object.keys(DOCUMENT_TYPES);

let cache: { raw: string; sources: DocumentSource[] } | null = null;

/**
 * The declared source folders, validated. Read from the environment every time
 * the variable changes (which in practice is at boot), so a test can spawn the
 * API with a different set without a restart dance.
 *
 * Nothing here touches the filesystem beyond `realpath` and `stat` on the roots
 * themselves — this is called by a screen.
 */
export async function documentSources(): Promise<DocumentSource[]> {
  const raw = String(process.env.MIGRATION_DOCUMENT_ROOTS ?? '').trim();
  if (cache && cache.raw === raw) return cache.sources;
  const out: DocumentSource[] = [];
  const declared = raw ? splitDeclaredRoots(raw) : [];
  for (let i = 0; i < declared.length; i++) {
    const p = declared[i];
    const id = `src${i + 1}`;
    if (!isAbsolute(p)) { out.push({ id, path: p, realPath: null, ok: false, detail: 'A source folder must be an absolute path.' }); continue; }
    const norm = resolve(p);
    if (norm === sep || norm === '/') { out.push({ id, path: p, realPath: null, ok: false, detail: 'The whole filesystem is not a document source. Name the folder the scans are actually in.' }); continue; }
    const forbidden = forbiddenRoot(norm);
    if (forbidden) { out.push({ id, path: p, realPath: null, ok: false, detail: `${forbidden} is a system directory and cannot be a document source.` }); continue; }
    let real: string;
    try { real = await realpath(norm); } catch (e: any) {
      out.push({ id, path: p, realPath: null, ok: false, detail: e?.code === 'ENOENT' ? 'That folder does not exist on this server.' : `That folder could not be read (${e?.code || e?.message}).` });
      continue;
    }
    // The realpath is checked too: a symlink at /srv/scans pointing at /etc is
    // the entire point of resolving before judging.
    const realForbidden = forbiddenRoot(real);
    if (real === sep || realForbidden) {
      out.push({ id, path: p, realPath: real, ok: false, detail: `That folder resolves to ${real}, which is a system directory and cannot be a document source.` });
      continue;
    }
    try {
      const s = await stat(real);
      if (!s.isDirectory()) { out.push({ id, path: p, realPath: real, ok: false, detail: 'That path is a file, not a folder.' }); continue; }
    } catch (e: any) {
      out.push({ id, path: p, realPath: real, ok: false, detail: `That folder could not be read (${e?.code || e?.message}).` });
      continue;
    }
    out.push({ id, path: p, realPath: real, ok: true, detail: 'Ready. Manifest paths are relative to this folder.' });
  }
  if (!cache || cache.raw !== raw) {
    if (out.length) log.log(`Document import sources: ${out.map((s) => `${s.id}=${s.path}${s.ok ? '' : ' (UNUSABLE: ' + s.detail + ')'}`).join(', ')}`);
    cache = { raw, sources: out };
  }
  return out;
}

/** Forget the validated roots — used when a test changes the environment. */
export function resetDocumentSources(): void { cache = null; }

/**
 * The root this batch is loading from. Refuses the WHOLE FILE (never a row) when
 * there is nothing declared or the choice is not one of ours, because that is a
 * decision about the load and re-running it will produce the same answer.
 */
export async function requireDocumentSource(choice: string | null | undefined): Promise<DocumentSource & { realPath: string }> {
  const sources = await documentSources();
  if (!sources.length) {
    throw new LoadRefusedError(
      'No document source folder has been declared on this server, so there is nowhere for this manifest to read files from. '
      + 'Documents are not uploaded through the browser — a council\'s scanned material is tens or hundreds of gigabytes — so the '
      + 'administrator who installed LGERP sets MIGRATION_DOCUMENT_ROOTS in the environment file to the folder holding the export '
      + '(for example the records share, mounted read-only) and restarts the API. Nothing else can point this at a folder, on purpose.');
  }
  const want = String(choice ?? '').trim();
  const usable = sources.filter((s) => s.ok);
  const picked = want
    ? sources.find((s) => s.id === want) ?? sources.find((s) => resolve(s.path) === resolve(want))
    : (usable.length === 1 ? usable[0] : undefined);
  if (!picked) {
    throw new LoadRefusedError(want
      ? `"${want}" is not one of the document source folders this server has been given. Choose one of: ${sources.map((s) => `${s.id} (${s.path})`).join(', ')}.`
      : `Choose which document source folder this manifest's paths are relative to: ${sources.map((s) => `${s.id} (${s.path})`).join(', ')}.`);
  }
  if (!picked.ok || !picked.realPath) throw new LoadRefusedError(`The document source folder ${picked.path} cannot be used: ${picked.detail}`);
  return picked as DocumentSource & { realPath: string };
}

/** Why one manifest row's file could not be taken, in words for the operator. */
export class DocumentFileError extends BadRequestException {}

export type ResolvedFile = {
  realPath: string; size: number; extension: string; contentType: string;
  /** The manifest path, normalised: backslashes turned round, a leading "./"
   *  dropped, empty and "." segments collapsed. This is what the loader keys a
   *  document on, so `Property/2021//scan.pdf` and `Property/2021/scan.pdf` are
   *  recognised as the same document rather than loaded as two. */
  relPath: string;
};

/**
 * Resolve ONE manifest path against ONE declared root, and refuse everything
 * that is not a readable, ordinary, plausibly-a-document file inside it.
 *
 * Throws DocumentFileError, which the framework records as a per-row error with
 * the message — a manifest naming a file that was deleted in 2011 is an ordinary
 * finding, not a broken load.
 */
export async function resolveDocumentFile(rootReal: string, relRaw: string): Promise<ResolvedFile> {
  const given = String(relRaw ?? '').trim();
  if (!given) throw new DocumentFileError('This row names no file.');
  if (given.includes('\0')) throw new DocumentFileError('That file path contains a NUL byte and was not read.');

  // A council's index CSV is written on Windows and uses backslashes. Convert
  // them BEFORE any of the checks below, so `..\..\etc\passwd` is judged as the
  // traversal it is rather than passing as one long odd-looking file name.
  const rel = given.replace(/\\/g, '/').replace(/^\.\//, '');

  if (rel.startsWith('/') || isAbsolute(rel) || /^[A-Za-z]:\//.test(rel) || rel.startsWith('//')) {
    throw new DocumentFileError(
      `"${given}" is an absolute path. Manifest paths are relative to the document source folder — give the path from inside it, e.g. "certificates/P100001-s107.pdf".`);
  }
  const rawSegments = rel.split('/');
  if (rawSegments.some((s) => s === '..')) {
    throw new DocumentFileError(`"${given}" points outside the document source folder. Manifest paths may not contain "..".`);
  }
  /* EMPTY AND "." SEGMENTS ARE COLLAPSED RATHER THAN REFUSED.
   *
   * `Property/2021//Rates notice.pdf` and `Property/./2021/Rates notice.pdf` are
   * the same path as `Property/2021/Rates notice.pdf` under every definition
   * there is. A doubled separator is what you get when a twenty-year-old export
   * concatenates a folder column that already ends in a slash with a file name
   * column, and a council's index is full of them.
   *
   * Refusing it bought nothing. An empty segment cannot escape anything, which
   * is why this sits AFTER the `..` check and AFTER the absolute/UNC check —
   * `//fileserv/share` is already refused as absolute above and never reaches
   * here. What refusing it cost was a hand edit on every affected row of a
   * 400,000-row index, for a path whose meaning was never in doubt.
   *
   * A TRAILING separator is a different thing and is still refused, by the
   * extension check below: `Property/2021/` names a folder, not a document. */
  const segments = rawSegments.filter((s) => s !== '' && s !== '.');
  if (!segments.length) throw new DocumentFileError(`"${given}" is not a usable path — it names no file.`);
  const cleaned = segments.join('/');

  const extension = (segments[segments.length - 1] || '').split('.').pop()!.toLowerCase();
  if (!cleaned.includes('.') || !DOCUMENT_TYPES[extension]) {
    throw new DocumentFileError(
      `"${given}" is not a kind of file this imports (${extension ? '.' + extension : 'no extension'}). `
      + `Documents are ${DOCUMENT_EXTENSIONS.map((e) => '.' + e).join(', ')}.`);
  }

  const joined = resolve(rootReal, cleaned);
  if (!isInside(rootReal, joined)) {
    throw new DocumentFileError(`"${given}" resolves outside the document source folder and was not read.`);
  }

  // THE SYMLINK CHECK. Everything above is textual and a symlink is precisely a
  // path that passes a textual check. realpath is what actually decides, and the
  // file is opened by the resolved name afterwards so that what is read is what
  // was checked.
  let real: string;
  try {
    real = await realpath(joined);
  } catch (e: any) {
    if (e?.code === 'ENOENT' || e?.code === 'ENOTDIR') throw new DocumentFileError(`There is no file at "${given}" in the document source folder.`);
    if (e?.code === 'EACCES' || e?.code === 'EPERM') throw new DocumentFileError(`"${given}" could not be read — the server does not have permission to open it.`);
    if (e?.code === 'ELOOP') throw new DocumentFileError(`"${given}" is a symbolic link that points at itself.`);
    throw new DocumentFileError(`"${given}" could not be read (${e?.code || e?.message}).`);
  }
  if (!isInside(rootReal, real)) {
    throw new DocumentFileError(
      `"${given}" is a link to ${real}, which is outside the document source folder. Links out of the source folder are not followed.`);
  }

  let size: number;
  try {
    const s = await stat(real);
    if (s.isDirectory()) throw new DocumentFileError(`"${given}" is a folder, not a file.`);
    if (!s.isFile()) throw new DocumentFileError(`"${given}" is not an ordinary file and was not read.`);
    size = s.size;
  } catch (e: any) {
    if (e instanceof DocumentFileError) throw e;
    if (e?.code === 'EACCES' || e?.code === 'EPERM') throw new DocumentFileError(`"${given}" could not be read — the server does not have permission to open it.`);
    throw new DocumentFileError(`"${given}" could not be read (${e?.code || e?.message}).`);
  }
  if (size === 0) throw new DocumentFileError(`"${given}" is empty (0 bytes). An empty file is a failed scan, not a document.`);
  if (size > MAX_DOCUMENT_BYTES) {
    throw new DocumentFileError(
      `"${given}" is ${(size / 1024 / 1024).toFixed(1)} MB, larger than the ${(MAX_DOCUMENT_BYTES / 1024 / 1024).toFixed(0)} MB limit for a single document. `
      + 'Raise MIGRATION_DOCUMENT_MAX_BYTES if this really is one document.');
  }

  return { realPath: real, size, extension, contentType: DOCUMENT_TYPES[extension], relPath: cleaned };
}

/**
 * Read a resolved file. Opened by its REALPATH and checked again on the open
 * handle, so the thing read is the thing that was resolved even if the tree
 * changes underneath a long load.
 */
export async function readDocumentFile(f: ResolvedFile): Promise<Buffer> {
  const h = await open(f.realPath, 'r').catch((e: any) => {
    if (e?.code === 'ENOENT') throw new DocumentFileError('That file was there when the manifest was checked and is not there now.');
    if (e?.code === 'EACCES' || e?.code === 'EPERM') throw new DocumentFileError('That file could not be opened — the server does not have permission.');
    throw new DocumentFileError(`That file could not be opened (${e?.code || e?.message}).`);
  });
  try {
    const s = await h.stat();
    if (!s.isFile()) throw new DocumentFileError('That path stopped being an ordinary file between the check and the read.');
    if (s.size > MAX_DOCUMENT_BYTES) throw new DocumentFileError('That file grew past the single-document size limit between the check and the read.');
    if (s.size === 0) throw new DocumentFileError('That file is empty (0 bytes).');
    const buf = Buffer.allocUnsafe(s.size);
    let off = 0;
    while (off < s.size) {
      const { bytesRead } = await h.read(buf, off, s.size - off, off);
      if (!bytesRead) break;
      off += bytesRead;
    }
    if (off !== s.size) throw new DocumentFileError('That file could not be read to the end.');
    return buf;
  } finally {
    await h.close().catch(() => undefined);
  }
}
