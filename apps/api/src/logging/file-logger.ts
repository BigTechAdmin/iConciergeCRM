import { ConsoleLogger, LogLevel } from '@nestjs/common';
import { RotatingFile } from './rotating-file';
import { redact } from './redact';
import { currentRequestId } from './request-context';

/**
 * File logging for the API.
 *
 * ## The problem this solves
 *
 * The API logs to stdout. On a council machine that stdout is a black console
 * window titled "LGERP API", and the window gets closed — by a person tidying
 * their desktop, by a reboot, by the machine's overnight patching. After the
 * restart there is no record that anything ever happened, so the first question
 * of every support call ("what did it say when it broke?") has no answer, and
 * the answer cannot be obtained retrospectively because the evidence was never
 * written down. Nothing else in this work matters if, when the watchdog says
 * "the job queue is dead-lettering", there is no log to look at.
 *
 * ## Off unless asked for
 *
 * With LOG_DIR unset, `createFileLogger()` returns undefined, main.ts does not
 * install a logger, and the API behaves exactly as it does today. Set LOG_DIR
 * and the same lines that go to the console are additionally written to a
 * rotated file — REDACTED (see redact.ts), which is the difference between a
 * log file and a copy of your most sensitive fields sitting outside every
 * access control the product has.
 *
 * ## Settings
 *
 *   LOG_DIR         (unset)          Folder for log files. Unset = off.
 *   LOG_FILE        lgerp-api.log    File name within it.
 *   LOG_MAX_BYTES   5242880 (5 MB)   Rotate when the file would exceed this.
 *   LOG_MAX_FILES   5                Rotated files kept. Worst case on disk is
 *                                    LOG_MAX_BYTES × (LOG_MAX_FILES + 1).
 *   LOG_LEVEL       (all)            Lowest level to record, or an explicit
 *                                    comma-separated list.
 *   LOG_CONSOLE     true             false stops writing to the console as well
 *                                    (for a service install where nobody can
 *                                    see it anyway).
 *   LOG_HTTP        errors           HTTP access lines: 'errors' (4xx/5xx),
 *                                    'all', or 'off'.
 *   LOG_MAX_LINE    4000             Characters per entry, so one enormous
 *                                    message cannot consume a rotation.
 */

const LADDER: LogLevel[] = ['fatal', 'error', 'warn', 'log', 'debug', 'verbose'];

function envInt(name: string, fallback: number): number {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

const DIR = (process.env.LOG_DIR || '').trim();
const FILE = (process.env.LOG_FILE || 'lgerp-api.log').trim() || 'lgerp-api.log';
const MAX_BYTES = envInt('LOG_MAX_BYTES', 5 * 1024 * 1024);
const MAX_FILES = envInt('LOG_MAX_FILES', 5);
const MAX_LINE = envInt('LOG_MAX_LINE', 4_000);
const CONSOLE = (process.env.LOG_CONSOLE ?? 'true') !== 'false';
const HTTP_MODE = ((process.env.LOG_HTTP || 'errors').trim().toLowerCase() as 'errors' | 'all' | 'off');

/** The single writer. Created only when a directory was configured. */
let writer: RotatingFile | null = DIR ? new RotatingFile(DIR, FILE, MAX_BYTES, MAX_FILES) : null;

export function isFileLoggingEnabled(): boolean { return writer !== null; }
export function logHttpMode(): 'errors' | 'all' | 'off' {
  if (!writer) return 'off';
  return HTTP_MODE === 'all' || HTTP_MODE === 'off' ? HTTP_MODE : 'errors';
}

/**
 * What the System Health screen shows about logging — including how many writes
 * have FAILED, because a log directory that silently stopped accepting writes is
 * the same class of problem as a backup that silently stopped running.
 */
export function logStatus() {
  return {
    enabled: writer !== null,
    file: writer ? writer.path : null,
    maxBytes: MAX_BYTES,
    maxFiles: MAX_FILES,
    httpMode: logHttpMode(),
    console: CONSOLE,
    ...(writer ? writer.stats : { written: 0, rotations: 0, failures: 0, lastError: null }),
  };
}

/** Local time WITH the offset. A council log read at 9am is read in local time,
 *  and an offset is what makes it comparable with a UTC line from anywhere else. */
function stamp(d = new Date()): string {
  const p = (n: number, w = 2) => String(Math.abs(n)).padStart(w, '0');
  const off = -d.getTimezoneOffset();
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`
    + `${off >= 0 ? '+' : '-'}${p(Math.floor(Math.abs(off) / 60))}:${p(Math.abs(off) % 60)}`;
}

/** Render whatever was passed to the logger as text, without ever throwing. */
function render(value: unknown): string {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (value instanceof Error) return `${value.name}: ${value.message}${value.stack ? `\n${value.stack}` : ''}`;
  try {
    const seen = new WeakSet();
    return JSON.stringify(value, (_k, v) => {
      if (typeof v === 'object' && v !== null) { if (seen.has(v)) return '[circular]'; seen.add(v); }
      return v;
    }) ?? String(value);
  } catch {
    return String(value);
  }
}

/**
 * Write one entry. Redaction happens HERE, on the fully rendered line, so it
 * applies no matter which of the six level methods produced it and no matter
 * what shape the caller passed.
 *
 * The console keeps today's raw output: it is transient, it is on the operator's
 * own screen, and changing it would change behaviour with no environment
 * variable set. The FILE is the durable artefact that leaves the machine, and it
 * is the one that gets scrubbed.
 */
function emit(level: LogLevel, context: string | undefined, body: string): void {
  if (!writer) return;
  const rid = currentRequestId();
  const line = `${stamp()}  ${level.toUpperCase().padEnd(7)} ${context ? `[${context}] ` : ''}${rid ? `(req ${rid}) ` : ''}${body}`;
  const capped = line.length > MAX_LINE ? `${line.slice(0, MAX_LINE)} …[${line.length - MAX_LINE} more characters]` : line;
  writer.write(redact(capped));
}

/** The HTTP access line, written by the request middleware.
 *  Method, route, status, duration, correlation id — and of the query string,
 *  only the parameter NAMES. The values are search terms, names and addresses. */
export function writeAccessLine(r: { id: string; method: string; path: string; status: number; ms: number; params: string[] }): void {
  if (!writer) return;
  const q = r.params.length ? ` params=${r.params.join(',')}` : '';
  // `emit` prefixes the correlation id from the request context, so it is not
  // repeated here.
  emit(r.status >= 500 ? 'error' : r.status >= 400 ? 'warn' : 'log', 'Http',
    `${r.method} ${r.path} → ${r.status} in ${r.ms}ms${q}`);
}

/**
 * Console + file. Extending ConsoleLogger rather than replacing it keeps the
 * console output identical to today's, including its colours and its context
 * formatting — the file is purely additive.
 */
class FileLogger extends ConsoleLogger {
  private write(level: LogLevel, message: any, params: any[]): void {
    if (!this.isLevelEnabled(level)) return;
    // Nest's convention: the last string argument is the context.
    let context: string | undefined = (this as any).context;
    const rest = [...params];
    if (rest.length && typeof rest[rest.length - 1] === 'string' && !String(rest[rest.length - 1]).includes('\n')) {
      context = rest.pop();
    }
    const parts = [render(message), ...rest.map(render)].filter(Boolean);
    emit(level, context, parts.join(' '));
  }

  log(message: any, ...p: any[]): void { if (CONSOLE) super.log(message, ...p); this.write('log', message, p); }
  error(message: any, ...p: any[]): void { if (CONSOLE) super.error(message, ...p); this.write('error', message, p); }
  warn(message: any, ...p: any[]): void { if (CONSOLE) super.warn(message, ...p); this.write('warn', message, p); }
  debug(message: any, ...p: any[]): void { if (CONSOLE) super.debug(message, ...p); this.write('debug', message, p); }
  verbose(message: any, ...p: any[]): void { if (CONSOLE) super.verbose(message, ...p); this.write('verbose', message, p); }
  fatal(message: any, ...p: any[]): void { if (CONSOLE) super.fatal(message, ...p); this.write('fatal', message, p); }
}

/**
 * Build the logger for main.ts, or undefined when no log directory is
 * configured — in which case Nest installs its own ConsoleLogger exactly as it
 * does today.
 */
export function createFileLogger(): ConsoleLogger | undefined {
  if (!writer) return undefined;
  const wanted = (process.env.LOG_LEVEL || '').trim().toLowerCase();
  let levels: LogLevel[] = LADDER;
  if (wanted) {
    levels = wanted.includes(',')
      ? wanted.split(',').map((s) => s.trim()).filter((s): s is LogLevel => (LADDER as string[]).includes(s))
      // A single name means "this level and everything more serious".
      : LADDER.slice(0, Math.max(0, LADDER.indexOf(wanted as LogLevel) + 1));
    if (!levels.length) levels = LADDER;
  }
  // No constructor context and no timestamp option, so the CONSOLE output stays
  // character-for-character what it is today; the levels are applied afterwards.
  const logger = new FileLogger();
  logger.setLogLevels(levels);
  // A first line so the file always says which build wrote it and where the
  // rotation limits are — the two things you want before reading anything else.
  emit('log', 'Logging', `File logging started → ${writer.path} (max ${MAX_BYTES} bytes × ${MAX_FILES + 1} files, http=${logHttpMode()})`);
  return logger;
}

/** Flush and release the file. Used by tests; the OS closes it on exit anyway. */
export function closeLogFile(): void { writer?.close(); }

/** Test seam: point the writer somewhere else at runtime. Not used in production. */
export function __setLogFileForTests(dir: string | null): void {
  writer?.close();
  writer = dir ? new RotatingFile(dir, FILE, MAX_BYTES, MAX_FILES) : null;
}
