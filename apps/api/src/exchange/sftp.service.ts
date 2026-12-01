import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TenantService } from '../database/tenant.service';
import { secrets } from '../identity/secret-store';
import { SFTP_KEY } from '../identity/sealed-columns';

/* =============================================================================
 * SFTP PUSH FOR SCHEDULED EXPORTS AND INTEGRATION FILES (build 34, CRM
 * compliance pack item 21).
 *
 * A destination is a server, a user, a private key, the server's host key, a
 * target folder and a file naming pattern. The private key is sealed in the key
 * vault like every other credential and is written, for the seconds a delivery
 * takes, to a temporary file only this process can read, then removed.
 *
 * HOW IT SENDS. Through the OpenSSH sftp client in batch mode (built into
 * Windows 10 and later and every Linux server), so there is no new dependency
 * and the cryptography is OpenSSH's own. The server's host key is required and
 * checked strictly: a delivery never goes to a server that cannot prove it is
 * the one the council set up. SFTP_BINARY names the client when it is not on
 * the path.
 *
 * WHAT IS LOGGED. Every file is a row in property.sftp_delivery with its result.
 * A failure is tried again after 30 seconds, 2, 10 and 30 minutes, 2 and 6 hours,
 * then given up on; administrators are told on their notifications when that
 * happens, and System Health shows failing deliveries until they are sorted out.
 * ===========================================================================*/
const BACKOFF_S = [30, 120, 600, 1800, 7200, 21600];
const CODE = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const HOST = /^[A-Za-z0-9.-]{1,253}$/;
const USER = /^[A-Za-z0-9._-]{1,64}$/;
const HOSTKEY = /^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp256|ecdsa-sha2-nistp384|ecdsa-sha2-nistp521)\s+[A-Za-z0-9+/=]{20,}$/;
const MAX_FILE = 50 * 1024 * 1024;

export function fileNameFrom(pattern: string, v: { name: string; ext: string; at?: Date }): string {
  const at = v.at || new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const date = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
  const time = `${pad(at.getHours())}${pad(at.getMinutes())}${pad(at.getSeconds())}`;
  const out = String(pattern || '{name} {date}.{ext}')
    .replace(/\{name\}/g, v.name).replace(/\{date\}/g, date).replace(/\{time\}/g, time).replace(/\{ext\}/g, v.ext);
  return out.replace(/[^A-Za-z0-9 ._()-]/g, '').replace(/\s+/g, ' ').trim().slice(0, 180) || `file ${date}.${v.ext}`;
}

@Injectable()
export class SftpService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('SftpPush');
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  constructor(private readonly tenant: TenantService) {}

  onModuleInit() {
    if (process.env.SFTP_DISPATCH === 'false') return;
    const every = Math.max(1000, Number(process.env.SFTP_POLL_MS || 15000));
    this.timer = setInterval(() => { void this.tick(); }, every);
    this.timer.unref?.();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  private async tick() {
    if (this.running) return;
    this.running = true;
    try {
      for (const council of this.tenant.councils()) {
        try { await this.dispatch(council); } catch (e: any) { if (!/does not exist/.test(String(e?.message))) this.log.warn(`${council}: ${e?.message || e}`); }
      }
    } finally { this.running = false; }
  }

  // ===========================================================================
  //  DESTINATIONS
  // ===========================================================================
  async destinations(council: string) {
    return this.tenant.query(council,
      `SELECT d.id, d.code, d.name, d.host, d.port, d.username, (d.private_key IS NOT NULL AND d.private_key <> '') AS "hasKey", d.host_key AS "hostKey",
              d.folder, d.name_pattern AS "namePattern", d.is_active AS "isActive", d.updated_at AS "updatedAt",
              (SELECT count(*)::int FROM property.sftp_delivery x WHERE x.destination_id=d.id AND x.status='delivered') AS delivered,
              (SELECT count(*)::int FROM property.sftp_delivery x WHERE x.destination_id=d.id AND x.status IN ('queued','failed')) AS waiting,
              (SELECT count(*)::int FROM property.sftp_delivery x WHERE x.destination_id=d.id AND x.status='gave_up') AS problems
         FROM property.sftp_destination d ORDER BY d.name`);
  }

  async saveDestination(council: string, user: string | null, b: any) {
    const code = String(b?.code || '').trim().toLowerCase();
    if (!CODE.test(code)) throw new BadRequestException('The code is lower case letters, numbers, dashes and underscores, for example finance-drop.');
    const [cur] = await this.tenant.query<any>(council, `SELECT * FROM property.sftp_destination WHERE code=$1`, [code]);
    const name = String(b?.name ?? cur?.name ?? '').trim().slice(0, 120);
    if (!name) throw new BadRequestException('Name the destination.');
    const host = String(b?.host ?? cur?.host ?? '').trim();
    if (!HOST.test(host)) throw new BadRequestException('The server is a host name or address, for example sftp.example.org.');
    const port = Math.round(Number(b?.port ?? cur?.port ?? 22));
    if (!(port >= 1 && port <= 65535)) throw new BadRequestException('The port is a number between 1 and 65535.');
    const username = String(b?.username ?? cur?.username ?? '').trim();
    if (!USER.test(username)) throw new BadRequestException('The user name is letters, numbers, dots, dashes and underscores.');
    const hostKey = b?.hostKey !== undefined ? (String(b.hostKey || '').trim().replace(/\s+/g, ' ').split(' ').slice(-2).join(' ') || null) : cur?.host_key || null;
    if (hostKey && !HOSTKEY.test(hostKey)) throw new BadRequestException('The host key is the server key type and value, for example "ssh-ed25519 AAAAC3...". Ask the server\'s administrator, or run ssh-keyscan.');
    const folder = String(b?.folder ?? cur?.folder ?? '/').trim() || '/';
    if (/["\r\n]/.test(folder) || folder.length > 300) throw new BadRequestException('The folder cannot contain quotation marks or line breaks.');
    const namePattern = String(b?.namePattern ?? cur?.name_pattern ?? '{name} {date}.{ext}').trim().slice(0, 120) || '{name} {date}.{ext}';
    if (!namePattern.includes('{ext}')) throw new BadRequestException('The file name pattern needs {ext}, so the file keeps its type.');
    const isActive = b?.isActive !== undefined ? !!b.isActive : (cur ? cur.is_active : true);
    let sealed: string | null | undefined;
    if (typeof b?.privateKey === 'string' && b.privateKey.trim()) {
      const k = b.privateKey.trim();
      if (!/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(k)) throw new BadRequestException('Paste the whole private key, from the BEGIN line to the END line.');
      if (/ENCRYPTED/.test(k)) throw new BadRequestException('That key has a passphrase. Use a key made for this purpose without one; it is kept sealed in the key vault.');
      sealed = await secrets.seal(this.tenant, council, SFTP_KEY(council, code), k.endsWith('\n') ? k : `${k}\n`);
    }
    if (b?.clearPrivateKey === true) sealed = null;
    await this.tenant.withUser(council, user, (c) => c.query(
      `INSERT INTO property.sftp_destination (code, name, host, port, username, private_key, host_key, folder, name_pattern, is_active, updated_by, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,now())
       ON CONFLICT (code) DO UPDATE SET name=$2, host=$3, port=$4, username=$5,
         private_key = CASE WHEN $12::boolean THEN $6 ELSE property.sftp_destination.private_key END,
         host_key=$7, folder=$8, name_pattern=$9, is_active=$10, updated_by=$11, updated_at=now()`,
      [code, name, host, port, username, sealed ?? null, hostKey, folder, namePattern, isActive, user, sealed !== undefined]));
    return (await this.destinations(council)).find((d: any) => d.code === code);
  }

  async deliveries(council: string, q: { destination?: string; status?: string } = {}) {
    const p: any[] = []; const where: string[] = [];
    if (q.destination) { p.push(q.destination); where.push(`d.code = $${p.length}`); }
    if (q.status === 'problems') where.push(`x.status IN ('failed','gave_up')`);
    else if (q.status) { p.push(q.status); where.push(`x.status = $${p.length}`); }
    return this.tenant.query(council,
      `SELECT x.id, d.code AS destination, d.name AS "destinationName", x.source, x.source_id AS "sourceId", x.file_name AS "fileName", x.status, x.attempts,
              x.last_error AS "lastError", x.next_attempt_at AS "nextAttemptAt", x.delivered_at AS "deliveredAt", x.created_at AS "createdAt",
              octet_length(x.content) AS "byteSize"
         FROM property.sftp_delivery x JOIN property.sftp_destination d ON d.id=x.destination_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY x.created_at DESC LIMIT 300`, p);
  }

  // ===========================================================================
  //  QUEUE AND SEND
  // ===========================================================================
  /** Queue a file for a destination. Returns the delivery id. */
  async queue(council: string, f: { destination: string; source: string; sourceId?: string | null; name: string; ext: string; content: Buffer }) {
    const [d] = await this.tenant.query<any>(council, `SELECT id, name_pattern, is_active FROM property.sftp_destination WHERE code=$1`, [f.destination]);
    if (!d) throw new NotFoundException(`There is no SFTP destination "${f.destination}".`);
    if (!d.is_active) throw new BadRequestException('That SFTP destination is switched off.');
    if (!f.content?.length || f.content.length > MAX_FILE) throw new BadRequestException('The file is empty or larger than 50 MB.');
    const fileName = fileNameFrom(d.name_pattern, { name: f.name, ext: f.ext });
    const [r] = await this.tenant.query<any>(council,
      `INSERT INTO property.sftp_delivery (destination_id, source, source_id, file_name, content) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
      [d.id, f.source.slice(0, 60), f.sourceId || null, fileName, f.content]);
    return { id: r.id as string, fileName };
  }

  async dispatch(council: string, limit = 10) {
    const rows = await this.tenant.query<any>(council,
      `UPDATE property.sftp_delivery x SET next_attempt_at = now() + interval '5 minutes'
        WHERE x.id IN (SELECT id FROM property.sftp_delivery WHERE status IN ('queued','failed') AND next_attempt_at <= now()
                        ORDER BY next_attempt_at LIMIT ${Math.min(50, limit)} FOR UPDATE SKIP LOCKED)
        RETURNING x.id, x.destination_id, x.file_name, x.content, x.attempts`);
    let sent = 0;
    for (const x of rows) if (await this.attempt(council, x)) sent++;
    return { sent };
  }

  /** Try one delivery now. */
  async retry(council: string, user: string | null, id: string) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw new BadRequestException('That is not a delivery id.');
    const r = await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE property.sftp_delivery SET status='queued', next_attempt_at=now() WHERE id=$1 AND status IN ('failed','gave_up') RETURNING id`, [id]));
    if (!r.rowCount) throw new BadRequestException('Only a failed delivery can be sent again.');
    await this.dispatch(council);
    return (await this.deliveries(council)).find((d: any) => d.id === id);
  }

  private async attempt(council: string, x: any): Promise<boolean> {
    const [d] = await this.tenant.query<any>(council, `SELECT * FROM property.sftp_destination WHERE id=$1`, [x.destination_id]);
    const tries = Number(x.attempts) + 1;
    let error: string | null = null;
    try {
      if (!d || !d.is_active) throw new Error('The destination has been switched off.');
      await this.send(council, d, x.file_name, x.content);
    } catch (e: any) { error = String(e?.message || e).slice(0, 500); }
    const ok = !error;
    const giveUp = !ok && (tries > BACKOFF_S.length || !d || !d.is_active);
    const status = ok ? 'delivered' : giveUp ? 'gave_up' : 'failed';
    await this.tenant.query(council,
      `UPDATE property.sftp_delivery SET attempts=$2, status=$3, last_error=$4, delivered_at=CASE WHEN $3='delivered' THEN now() ELSE delivered_at END,
              next_attempt_at=now() + make_interval(secs => $5) WHERE id=$1`,
      [x.id, tries, status, error, status === 'failed' ? BACKOFF_S[tries - 1] : 0]);
    if (status === 'gave_up' || (status === 'failed' && tries === 1)) {
      await this.tenant.query(council,
        `INSERT INTO property.staff_notification (user_id, kind, title, body)
         SELECT u.id, 'integration', $1, $2 FROM platform.app_user u JOIN platform.app_role r ON r.id=u.role_id
          WHERE u.is_active AND COALESCE(u.is_service_account,false)=false AND ('*' = ANY(r.permissions) OR 'admin.health' = ANY(r.permissions))`,
        [status === 'gave_up' ? 'An SFTP delivery was given up on' : 'An SFTP delivery failed and will be tried again',
         `${x.file_name} to ${d?.name || 'a destination'}: ${error}`]).catch(() => undefined);
    }
    return ok;
  }

  /** The delivery itself: the key and the host key in a private temporary folder, sftp in batch mode. */
  private async send(council: string, d: any, fileName: string, content: Buffer) {
    if (!d.host_key) throw new Error('The server\'s host key has not been entered, so the server cannot be checked. Enter it on the destination.');
    const key = await secrets.readOrNull(this.tenant, council, SFTP_KEY(council, d.code), d.private_key);
    if (!key) throw new Error('The destination has no private key.');
    const dir = await mkdtemp(join(tmpdir(), 'lgerp-sftp-'));
    try {
      const keyFile = join(dir, 'id'); const known = join(dir, 'known_hosts'); const local = join(dir, 'file'); const batch = join(dir, 'batch');
      await writeFile(keyFile, key, { mode: 0o600 });
      await writeFile(known, `${Number(d.port) === 22 ? d.host : `[${d.host}]:${d.port}`} ${d.host_key}\n`, { mode: 0o600 });
      await writeFile(local, content, { mode: 0o600 });
      const folder = String(d.folder || '/');
      await writeFile(batch, `cd "${folder}"\nput "${local}" "${fileName.replace(/"/g, '')}"\nbye\n`, { mode: 0o600 });
      const bin = process.env.SFTP_BINARY || 'sftp';
      const args = ['-b', batch, '-i', keyFile, '-P', String(d.port), '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
        '-o', `UserKnownHostsFile=${known}`, '-o', 'IdentitiesOnly=yes', '-o', 'ConnectTimeout=20', `${d.username}@${d.host}`];
      await new Promise<void>((resolve, reject) => {
        execFile(bin, args, { timeout: 120_000, windowsHide: true }, (err, _out, stderr) => {
          if (!err) return resolve();
          const why = String(stderr || '').trim().split(/\r?\n/).filter(Boolean).slice(-2).join(' ') || err.message;
          reject(new Error((err as any).code === 'ENOENT'
            ? 'The OpenSSH sftp client is not installed on the server running iConciergeCRM. Install it, or set SFTP_BINARY.'
            : /Host key verification failed|REMOTE HOST IDENTIFICATION/i.test(why) ? 'The server\'s host key did not match the one entered, so nothing was sent.' : why.slice(0, 400)));
        });
      });
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /** Send a small test file now, outside the queue, and say what happened. */
  async test(council: string, code: string) {
    const [d] = await this.tenant.query<any>(council, `SELECT * FROM property.sftp_destination WHERE code=$1`, [code]);
    if (!d) throw new NotFoundException('There is no such destination.');
    const name = fileNameFrom(d.name_pattern, { name: 'connection test', ext: 'txt' });
    try {
      await this.send(council, d, name, Buffer.from(`Connection test from iConciergeCRM, ${new Date().toISOString()}\r\n`, 'utf8'));
      return { ok: true, message: `Delivered ${name} to ${d.folder} on ${d.host}.` };
    } catch (e: any) { return { ok: false, message: String(e?.message || e) }; }
  }
}
