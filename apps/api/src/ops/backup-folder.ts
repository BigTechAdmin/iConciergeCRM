import { accessSync, constants, existsSync, mkdirSync, readFileSync, statSync } from 'fs';
import { join, resolve, sep } from 'path';

/* =============================================================================
 * WHERE A BACKUP FROM ADMINISTRATION GOES (build 60, Changes for Claude v20).
 *
 * "The Backup and Restore screens are still showing alerts, please fix."
 *
 * Builds 51 to 58 asked the server for BACKUP_DIR and a folder mounted at /backups,
 * and build 58's deploy writes both. A server whose deploy could not (its compose
 * file already had an override of its own, or its release script was not updated)
 * still showed the warning. The API now looks for itself: a folder that comes from
 * the server is one the container did not create, and /proc/self/mountinfo lists
 * exactly those. In order:
 *
 *   1. BACKUP_DIR, when it is set                      (as before)
 *   2. not in a container: <install>/backups           (as before; Windows and Start.bat)
 *   3. /backups, when it is mounted from the server    (BACKUP_DIR forgotten)
 *   4. a mounted folder whose name says backup         (the council's own name for it)
 *   5. the attachments folder's own mount, in a
 *      _lgerp-backups folder beside the councils' files (always kept, so always safe;
 *      the attachment listing only ever walks a council's own folder)
 *   6. otherwise <install>/backups, and the warning stays, because nothing would keep it
 *
 * Every candidate must be a folder the API can write to.
 * ========================================================================== */
export const IN_CONTAINER = existsSync('/.dockerenv') || existsSync('/run/.containerenv');

const SKIP_FS = new Set(['proc', 'sysfs', 'tmpfs', 'devpts', 'mqueue', 'cgroup', 'cgroup2', 'overlay', 'shm', 'devtmpfs', 'securityfs',
  'debugfs', 'nsfs', 'tracefs', 'fusectl', 'configfs', 'pstore', 'bpf', 'hugetlbfs', 'autofs', 'binfmt_misc', 'rpc_pipefs', 'ramfs']);

/** Directories mounted into this container from outside it. */
export function serverMounts(info?: string): string[] {
  let text = info;
  if (text == null) { try { text = readFileSync('/proc/self/mountinfo', 'utf8'); } catch { return []; } }
  const out: string[] = [];
  for (const line of text.split('\n')) {
    const [left, right] = line.split(' - ');
    if (!left || !right) continue;
    const f = left.split(' ');
    const mp = (f[4] || '').replace(/\\040/g, ' ');
    const fstype = right.split(' ')[0];
    if (!mp || mp === '/' || SKIP_FS.has(fstype)) continue;
    if (/^\/(proc|sys|dev|run\/secrets)(\/|$)/.test(mp) || /^\/etc\//.test(mp)) continue;
    out.push(mp);
  }
  return [...new Set(out)];
}

function writableDir(dir: string, create = false): boolean {
  try {
    if (create && !existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o750 });
    if (!statSync(dir).isDirectory()) return false;
    accessSync(dir, constants.W_OK);
    return true;
  } catch { return false; }
}

export type BackupFolder = { dir: string; how: 'env' | 'install' | 'mounted' | 'named' | 'attachments' | 'unsafe'; kept: boolean };

let cached: BackupFolder | null = null;
export function backupFolder(root: string, opts: { mounts?: string[]; inContainer?: boolean; fresh?: boolean } = {}): BackupFolder {
  if (cached && !opts.fresh && !opts.mounts) return cached;
  const inContainer = opts.inContainer ?? IN_CONTAINER;
  const pick = (): BackupFolder => {
    if (process.env.BACKUP_DIR) return { dir: resolve(process.env.BACKUP_DIR), how: 'env', kept: true };
    const local = resolve(join(root, 'backups'));
    if (!inContainer) return { dir: local, how: 'install', kept: true };
    const mounts = opts.mounts ?? serverMounts();
    if (mounts.includes('/backups') && writableDir('/backups')) return { dir: '/backups', how: 'mounted', kept: true };
    const named = mounts.find((m) => /backup/i.test(m) && writableDir(m));
    if (named) return { dir: named, how: 'named', kept: true };
    const att = resolve(process.env.ATTACHMENT_DIR || '/var/lib/lgerp/attachments');
    const holder = mounts.filter((m) => att === m || att.startsWith(m.endsWith(sep) ? m : m + sep)).sort((a, b) => b.length - a.length)[0];
    if (holder) { const d = join(holder, '_lgerp-backups'); if (writableDir(d, true)) return { dir: d, how: 'attachments', kept: true }; }
    return { dir: local, how: 'unsafe', kept: false };
  };
  const f = pick();
  if (!opts.mounts) cached = f;
  return f;
}

/** A sentence for the screens: where the backups are, and why that is safe. */
export function backupFolderNote(f: BackupFolder): string | null {
  if (f.how === 'mounted') return `Backups are kept in ${f.dir}, a folder from the server, so they outlive the container.`;
  if (f.how === 'named') return `Backups are kept in ${f.dir}, the server's backup folder mounted into the container, so they outlive it.`;
  if (f.how === 'attachments') return `Backups are kept in ${f.dir}, on the server folder that already holds the attachments, so they outlive the container. To keep them on a disk of their own, set BACKUP_DIR (see the administration manual, Backups).`;
  return null;
}
