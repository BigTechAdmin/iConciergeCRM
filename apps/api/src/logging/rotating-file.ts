import { closeSync, existsSync, fstatSync, mkdirSync, openSync, renameSync, unlinkSync, writeSync } from 'fs';
import { join } from 'path';

/**
 * A size-rotated append-only log file, written by hand.
 *
 * ## Why by hand
 *
 * LGERP installs from a zip onto a council machine that may never see the
 * internet, so every dependency is a liability and `winston` + a rotation
 * transport is three of them. What is actually needed here is small enough to
 * read in one sitting: append lines, and when the file gets big, shuffle it
 * along and start a new one.
 *
 * ## The three properties that matter
 *
 * 1. **It must not lose lines.** Writes are synchronous. An async queue would be
 *    faster and would lose whatever was still in the queue at the moment the
 *    process died — which is precisely the moment you most want the log. The
 *    cost is a handful of microseconds per line to the OS page cache; these are
 *    a few hundred bytes to a local disk, not a network round trip. Rotation
 *    happens BEFORE the line is written and the line then goes to the new file,
 *    so a rotation can never swallow the entry that triggered it.
 *
 * 2. **It must never throw into application code.** Logging is called from
 *    request handlers and from background timers. A full disk, a folder someone
 *    deleted, a file locked by a virus scanner: none of those may become an
 *    exception in the code that was only reporting on itself. Every entry point
 *    is guarded, failures are counted, and after a failure writing is muted for
 *    a short interval so a broken disk costs one failed syscall every 30
 *    seconds instead of one per log line.
 *
 * 3. **It must not fill the disk it is protecting.** A bounded number of files
 *    of a bounded size, so the worst case is known in advance:
 *    LOG_MAX_BYTES × (LOG_MAX_FILES + 1).
 *
 * ## On Windows
 *
 * Renaming a file that another process has open fails on Windows. If rotation
 * cannot rename, we keep writing to the current file rather than losing the
 * line or crashing — an over-sized log is a much smaller problem than a missing
 * one. The next attempt tries again.
 */
export class RotatingFile {
  private fd: number | null = null;
  private size = 0;
  private mutedUntil = 0;

  /** Diagnostics for the System Health screen — visible without reading the file. */
  readonly stats = { written: 0, rotations: 0, failures: 0, lastError: null as string | null };

  constructor(
    readonly dir: string,
    readonly name: string,
    private readonly maxBytes: number,
    private readonly maxFiles: number,
  ) {}

  get path(): string { return join(this.dir, this.name); }

  /** Open (or re-open) the current file. Returns false if it could not be opened. */
  private ensureOpen(): boolean {
    if (this.fd !== null) return true;
    try {
      mkdirSync(this.dir, { recursive: true });
      this.fd = openSync(this.path, 'a');
      this.size = fstatSync(this.fd).size;
      return true;
    } catch (e: any) {
      this.note(e);
      return false;
    }
  }

  /**
   * Shuffle `lgerp-api.log` → `.1` → `.2` … dropping the oldest, then start a
   * fresh file. Best-effort throughout: any failure leaves the current file open
   * and writable.
   */
  private rotate(): void {
    try {
      if (this.fd !== null) { closeSync(this.fd); this.fd = null; }
      for (let i = this.maxFiles - 1; i >= 1; i--) {
        const from = `${this.path}.${i}`;
        const to = `${this.path}.${i + 1}`;
        if (!existsSync(from)) continue;
        // Deleting the destination first is what actually enforces the bound:
        // on the first pass `to` is `.maxFiles`, the oldest kept file, and this
        // is where it goes.
        try { if (existsSync(to)) unlinkSync(to); } catch { /* the rename below overwrites it on POSIX */ }
        try { renameSync(from, to); } catch { /* leave it; the next rotation retries */ }
      }
      if (existsSync(this.path)) renameSync(this.path, `${this.path}.1`);
      this.stats.rotations++;
    } catch (e: any) {
      this.note(e);
    } finally {
      // Whether or not the shuffle worked, we must end up with an open file.
      this.ensureOpen();
    }
  }

  /**
   * Append one entry. `entry` may contain newlines (a stack trace); it is
   * written as a single unit so rotation cannot split it across two files.
   */
  write(entry: string): void {
    if (!entry) return;
    const now = Date.now();
    if (now < this.mutedUntil) return;
    try {
      if (!this.ensureOpen()) { this.mute(); return; }
      const buf = Buffer.from(entry.endsWith('\n') ? entry : entry + '\n', 'utf8');
      // Rotate first, so the line that pushed us over the limit lands in the new
      // file rather than making the old one oversized.
      if (this.size > 0 && this.size + buf.length > this.maxBytes) this.rotate();
      if (this.fd === null) { this.mute(); return; }
      // writeSync is allowed to write fewer bytes than asked for; loop until the
      // whole entry is on disk, or a line would silently lose its tail.
      let off = 0;
      while (off < buf.length) off += writeSync(this.fd, buf, off, buf.length - off);
      this.size += buf.length;
      this.stats.written++;
    } catch (e: any) {
      this.note(e);
      // The descriptor may be the problem (folder deleted, disk removed). Drop
      // it so the next attempt re-opens rather than writing into nothing.
      try { if (this.fd !== null) closeSync(this.fd); } catch { /* already gone */ }
      this.fd = null;
      this.mute();
    }
  }

  close(): void {
    try { if (this.fd !== null) closeSync(this.fd); } catch { /* shutting down anyway */ }
    this.fd = null;
  }

  private mute(): void { this.mutedUntil = Date.now() + 30_000; }

  private note(e: any): void {
    this.stats.failures++;
    this.stats.lastError = String(e?.message || e).slice(0, 300);
    // One line to stderr the first time, so a council that configured a log
    // directory and got no file finds out why. Not every time: a broken disk
    // must not turn into a second flood on the console.
    if (this.stats.failures === 1) {
      try { process.stderr.write(`[LGERP] Could not write the log file at ${this.path}: ${this.stats.lastError}\n`); } catch { /* stderr is gone too */ }
    }
  }
}
