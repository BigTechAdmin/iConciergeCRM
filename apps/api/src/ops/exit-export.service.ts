import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { TenantService } from '../database/tenant.service';
import { AttachmentStorageService } from '../storage/attachment-storage.service';
import { BLOB_COLUMNS } from '../storage/attachment-columns';
import { APP_BUILD } from '../version';

/**
 * THE EXIT EXPORT (WP18.05, WP18.12, BR-E07; migration 0334).
 *
 * Everything the council has put into LGERP, in open formats, in one folder
 * on the server, for the day it leaves (or a rehearsal of that day):
 *
 *   tables/<schema>.<table>.csv   every table, with a header row, UTF-8
 *   files/<table>/<id>_<name>     every attachment, decrypted, as the file it was
 *   schema.json                   every table's columns and types
 *   manifest.json                 counts, the build, and a SHA-256 for every file written
 *   README.txt                    what the folder is, and the ownership statement
 *
 * Left out, and said so in the README: credentials (password hashes, second
 * factor seeds, sealed secrets, token hashes). They are not council data,
 * they are useless anywhere else, and handing them over would be the opposite
 * of what an exit is for. Bank details, which ARE council data, are included.
 *
 * Runs in the background; the run is recorded in platform.exit_export.
 */
/**
 * WHICH SCHEMAS. Every schema the product creates, found rather than listed.
 * Until 2 November this was a fixed list of four, written when there were four,
 * and the records disposal register, the process maps, the import history and
 * the reporting catalogue (41 tables) were silently left out of every exit
 * export. Postgres's own catalogues are the only thing excluded now.
 */
export const SYSTEM_SCHEMA = /^(pg_.*|information_schema)$/;

/**
 * WHAT IS LEFT OUT. A credential is anything that would let the holder sign
 * in, call a service as the council, or prove it is the council: password and
 * second-factor material, API keys and secrets, bearer tokens and single-use
 * link tokens, the ATO machine credential, wallet signing certificates. Most of
 * these are sealed in the database, and they are still left out: a sealed
 * secret is useless anywhere else and an exit is the opposite of handing one
 * over.
 *
 * Until 2 November the test was an exact list of fourteen names, and about
 * fifteen sealed secrets added since (the ATO credential and its password, the
 * Asset Vision, EFTPOS terminal, SMS and transcription keys, the wallet
 * certificates, the ticketing platform secret, GIS tokens and single-use link
 * tokens) were written out in every export. So the test is now a set of
 * patterns, and db/recoverytest.js fails the build when a column that LOOKS
 * like a credential is exported without being named in EXPORT_KEPT_ON_PURPOSE
 * with the reason it is not one.
 */
const CREDENTIAL_PATTERNS: RegExp[] = [
  /(^|_)(password|passwd|password_hash|secret|secret_hash|api_key|apikey|private_key|client_secret|service_account)$/i,
  /(^|_)(credential|credentials|credential_blob|credential_password)$/i,
  /(^|_)(mfa_secret|mfa_pending_secret|recovery_codes?|code_hash|token_hash|webhook_secret|api_secret)$/i,
  /(^|_)token$/i,
  /(^|_)nonce$/i,
  /(^|_)certificate$/i,
];
/** Whole columns that are credentials whatever they are called. */
const CREDENTIAL_COLUMNS = new Set([
  'imports.import_credential.payload',
]);

/**
 * Columns whose NAME looks like a credential and which are not one, each with
 * the reason. The suite checks every exported column against a wider net than
 * the patterns above, and a new one that is not here fails the build.
 */
export const EXPORT_KEPT_ON_PURPOSE: Record<string, string> = {
  'platform.edrms_capture.capture_token': 'Matches a record to the copy the records system sends back. It signs nobody in.',
  'platform.edrms_return_line.capture_token': 'The same matching value, as the records system returned it.',
  'platform.edrms_drop_config.return_token_column': 'The name of a column in the records system\'s return file, not a token.',
  'property.ticket.qr_token': 'Admits the ticket holder at the door. A council moving systems needs it to honour tickets already sold.',
  'platform.integration_client.secret_hint': 'The last characters of a key, shown so an administrator can tell keys apart. Not usable.',
  'platform.sso_config.scim_token_hint': 'The same kind of hint for the directory sync token.',
  'platform.integration_client_use.tokens_issued': 'A count.',
  'platform.theme_version.tokens': 'Design tokens: the colours and sizes of a council theme, not a credential. A council leaving keeps its look.',
  'platform.push_config.public_key': 'A public key, given to every browser that subscribes.',
  'platform.push_credential.fcm_token_uri': 'Google\'s published token address, the same for everybody.',
  'property.animal.desexing_certificate': 'The certificate number, which is the council\'s record.',
  'platform.auth_policy.local_password_policy': 'The password rules (length, history), not a password.',
  'property.contribution_t1_settings.api_token_env': 'The NAME of the server environment variable that holds the TechnologyOne token (for example T1_API_TOKEN). The token itself is never stored.',
  'property.stp_sbr_settings.credential_abn': 'Which ABN the installed ATO credential is for. Holds no part of it.',
  'property.stp_sbr_settings.credential_alias': 'The credential\'s name. Holds no part of it.',
  'property.stp_sbr_settings.credential_subject': 'Who the credential was issued to. Holds no part of it.',
  'property.stp_sbr_settings.credential_fingerprint': 'A fingerprint identifying the credential. Holds no part of it.',
  'property.stp_sbr_settings.credential_format': 'The file format of the credential.',
  'property.range_coach.credentials': 'A coach\'s qualifications, as a person reads them.',
  'property.volunteer_credential.kind': 'A volunteer\'s qualification.',
  'property.ticketing_settings.apple_wwdr': 'Apple\'s published intermediate certificate, the same for everybody.',
  'platform.siem_destination.ca_cert': 'The public certificate of the authority that signed the council\'s syslog receiver. Public by nature; it proves who the receiver is and signs nobody in.',
};

export function isCredentialColumn(schema: string, table: string, column: string, type = ''): boolean {
  const q = `${schema}.${table}.${column}`;
  if (EXPORT_KEPT_ON_PURPOSE[q]) return false;
  /* A yes/no, a number or a date holds no secret: must_change_password and
     print_on_certificate are the council's settings and stay in. */
  if (/^(boolean|smallint|integer|bigint|numeric|real|double|date|timestamp)/.test(type)) return false;
  if (CREDENTIAL_COLUMNS.has(q)) return true;
  return CREDENTIAL_PATTERNS.some((re) => re.test(column));
}

@Injectable()
export class ExitExportService {
  private readonly log = new Logger('ExitExport');
  private running = new Set<string>();
  constructor(private readonly tenant: TenantService, private readonly storage: AttachmentStorageService) {}

  private baseDir() {
    return process.env.EXIT_EXPORT_DIR || path.join(process.cwd(), '..', '..', 'exports');
  }

  async list(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT e.id, e.started_at AS "startedAt", e.finished_at AS "finishedAt", e.status, e.folder, e.tables,
              e.rows_written::bigint AS "rowsWritten", e.files_written AS "filesWritten", e.bytes_written::bigint AS "bytesWritten",
              e.problems, u.display_name AS "startedBy"
         FROM platform.exit_export e LEFT JOIN platform.app_user u ON u.id = e.started_by
        ORDER BY e.started_at DESC LIMIT 50`);
    return rows.map((r) => ({ ...r, id: Number(r.id), rowsWritten: r.rowsWritten == null ? null : Number(r.rowsWritten), bytesWritten: r.bytesWritten == null ? null : Number(r.bytesWritten) }));
  }

  async start(council: string, user: string | null) {
    if (this.running.has(council)) throw new BadRequestException('An exit export is already running for this council.');
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '_');
    const folder = path.resolve(this.baseDir(), `lgerp-exit-${council.toLowerCase()}-${stamp}`);
    fs.mkdirSync(path.join(folder, 'tables'), { recursive: true });
    fs.mkdirSync(path.join(folder, 'files'), { recursive: true });
    const id = await this.tenant.withUser(council, user, async (c) => (await c.query(
      `INSERT INTO platform.exit_export (folder, started_by) VALUES ($1,$2) RETURNING id`, [folder, user])).rows[0].id);
    this.running.add(council);
    this.run(council, user, id, folder).catch((e) => this.log.error(`Exit export ${id} failed: ${e?.message || e}`)).finally(() => this.running.delete(council));
    return { id: Number(id), folder, status: 'running' };
  }

  /** Waits for a run to finish (for tests and a caller who would rather block). */
  async waitFor(council: string, id: number | string, timeoutMs = 600_000) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      const r = (await this.tenant.query<any>(council, `SELECT status FROM platform.exit_export WHERE id=$1`, [id]))[0];
      if (r && r.status !== 'running') return r.status;
      await new Promise((res) => setTimeout(res, 500));
    }
    return 'running';
  }

  private csvCell(v: any): string {
    if (v === null || v === undefined) return '';
    let s: string;
    if (v instanceof Date) s = v.toISOString();
    else if (Buffer.isBuffer(v)) s = '';
    else if (typeof v === 'object') s = JSON.stringify(v);
    else s = String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }

  private async run(council: string, user: string | null, id: number, folder: string) {
    const manifest: Record<string, string> = {};
    const problems: any[] = [];
    let tables = 0, rows = 0, files = 0, bytes = 0;
    const otherFiles: Array<{ schema: string; table: string; column: string; columns: string[] }> = [];
    const hashFile = (rel: string) => { manifest[rel] = createHash('sha256').update(fs.readFileSync(path.join(folder, rel))).digest('hex'); };
    try {
      const list = await this.tenant.query<any>(council,
        `SELECT n.nspname AS schema, c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE c.relkind IN ('r','p') AND n.nspname !~ $1 ORDER BY 1, 2`, [SYSTEM_SCHEMA.source]);
      const schema: any = {};
      for (const t of list) {
        const cols = await this.tenant.query<any>(council,
          `SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type
             FROM pg_attribute a WHERE a.attrelid = to_regclass($1) AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`,
          [`${t.schema}.${t.name}`]);
        const secret = (c: any) => isCredentialColumn(t.schema, t.name, c.name, c.type);
        const kept = cols.filter((c: any) => !secret(c));
        schema[`${t.schema}.${t.name}`] = { columns: kept.map((c: any) => ({ name: c.name, type: c.type })), credentialColumnsLeftOut: cols.filter(secret).map((c: any) => c.name) };
        const rel = `tables/${t.schema}.${t.name}.csv`;
        const out = fs.openSync(path.join(folder, rel), 'w');
        fs.writeSync(out, kept.map((c: any) => this.csvCell(c.name)).join(',') + '\r\n');
        /* A bytea column is either an attachment (BLOB_COLUMNS, written out
           decrypted below), a short digest such as a SHA-256, written into the
           CSV as hex, or some other stored file such as the council logo,
           written out below as it is. */
        const blobSet = new Set(BLOB_COLUMNS.map((b) => `${b.table}.${b.column}`));
        const select = kept.map((c: any) => {
          if (c.type !== 'bytea') return quote(c.name);
          const col = quote(c.name);
          const short = blobSet.has(`${t.schema}.${t.name}.${c.name}`) ? 'false' : `octet_length(${col}) <= 64`;
          return `CASE WHEN ${col} IS NULL THEN NULL WHEN ${short} THEN encode(${col}, 'hex') ELSE '(file, ' || octet_length(${col}) || ' bytes; see files/)' END AS ${col}`;
        }).join(', ') || 'NULL';
        for (const c of kept.filter((x: any) => x.type === 'bytea' && !blobSet.has(`${t.schema}.${t.name}.${x.name}`))) {
          otherFiles.push({ schema: t.schema, table: t.name, column: c.name, columns: kept.map((k: any) => k.name) });
        }
        let n = 0;
        try {
          await this.tenant.withUser(council, user, async (c) => {
            await c.query(`DECLARE exit_cur NO SCROLL CURSOR FOR SELECT ${select} FROM ${quote(t.schema)}.${quote(t.name)}`);
            for (;;) {
              const batch = (await c.query(`FETCH 2000 FROM exit_cur`)).rows;
              if (!batch.length) break;
              const text = batch.map((r: any) => kept.map((col: any) => this.csvCell(r[col.name])).join(',')).join('\r\n') + '\r\n';
              fs.writeSync(out, text); n += batch.length;
            }
            await c.query(`CLOSE exit_cur`);
          });
        } catch (e: any) {
          problems.push({ table: `${t.schema}.${t.name}`, problem: e?.message || String(e) });
        } finally { fs.closeSync(out); }
        tables++; rows += n; hashFile(rel);
      }
      fs.writeFileSync(path.join(folder, 'schema.json'), JSON.stringify(schema, null, 2));
      hashFile('schema.json');

      // Every attachment, decrypted, as the file it was.
      for (const spec of BLOB_COLUMNS) {
        if (!(await this.tenant.query<any>(council, `SELECT to_regclass($1) IS NOT NULL AS ok`, [spec.table]))[0]?.ok) continue;
        const ext = spec.external;
        const ids = await this.tenant.query<any>(council,
          `SELECT id::text AS id, ${spec.nameCol ? `${quote(spec.nameCol)}::text` : 'NULL'} AS name FROM ${spec.table}
            WHERE ${quote(spec.column)} IS NOT NULL${ext ? ` OR ${quote(ext.keyCol)} IS NOT NULL` : ''}`);
        if (!ids.length) continue;
        const dir = path.join(folder, 'files', `${spec.table}.${spec.column}`);
        fs.mkdirSync(dir, { recursive: true });
        for (const r of ids) {
          try {
            const row = (await this.tenant.query<any>(council,
              `SELECT ${quote(spec.column)} AS inline${ext ? `, ${quote(ext.storageCol)} AS storage, ${quote(ext.keyCol)} AS key` : ''} FROM ${spec.table} WHERE id::text=$1`, [r.id]))[0];
            const data = await this.storage.get({ council, table: spec.table, column: spec.column, rowKey: r.id }, row?.storage || 'database', row?.key || null, row?.inline || null);
            const safe = String(r.name || 'file').replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 120);
            const rel = path.relative(folder, path.join(dir, `${r.id}_${safe}`)).split(path.sep).join('/');
            fs.writeFileSync(path.join(folder, rel), data);
            files++; bytes += data.length; hashFile(rel);
          } catch (e: any) {
            problems.push({ file: `${spec.table}.${spec.column} ${r.id}`, problem: e?.message || String(e) });
          }
        }
      }

      // Any other stored file, as it is: named by the row's key and its own file name where it has one.
      for (const o of otherFiles) {
        const keyCols = (await this.tenant.query<any>(council,
          `SELECT a.attname AS name FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
            WHERE i.indrelid = to_regclass($1) AND i.indisprimary ORDER BY a.attnum`, [`${o.schema}.${o.table}`])).map((r: any) => r.name);
        const keyExpr = keyCols.length ? keyCols.map((k: string) => `${quote(k)}::text`).join(` || '_' || `) : 'ctid::text';
        const nameExpr = o.columns.includes('file_name') ? 'file_name::text' : 'NULL';
        const found = await this.tenant.query<any>(council,
          `SELECT ${keyExpr} AS k, ${nameExpr} AS name, ${quote(o.column)} AS data FROM ${quote(o.schema)}.${quote(o.table)}
            WHERE octet_length(${quote(o.column)}) > 64`);
        if (!found.length) continue;
        const dir = path.join(folder, 'files', `${o.schema}.${o.table}.${o.column}`);
        fs.mkdirSync(dir, { recursive: true });
        for (const r of found) {
          const safe = (s: string) => String(s).replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 120);
          const rel = path.relative(folder, path.join(dir, `${safe(r.k)}_${safe(r.name || 'file')}`)).split(path.sep).join('/');
          fs.writeFileSync(path.join(folder, rel), r.data);
          files++; bytes += r.data.length; hashFile(rel);
        }
      }

      const councilRow = (await this.tenant.query<any>(council, `SELECT code, name FROM platform.council ORDER BY created_at LIMIT 1`))[0] || {};
      const readme = [
        `LGERP exit export for ${councilRow.name || council} (${councilRow.code || council})`,
        `Made ${new Date().toISOString()} from build ${APP_BUILD}.`,
        '',
        'This folder holds all of the council\'s data held in LGERP, in open formats:',
        '  tables/   one CSV file per table, UTF-8, with a header row. Dates are ISO 8601. JSON columns are JSON text.',
        '  files/    every attachment, decrypted, named <record id>_<original file name>, one folder per table.',
        '  schema.json    the columns and data types of every table.',
        '  manifest.json  the counts, and a SHA-256 checksum for every file in this folder.',
        '',
        'OWNERSHIP. The data in this folder belongs to the council. Big Technology Consulting holds no right to it',
        'and keeps no copy beyond what the council\'s contract says about backups and their deletion.',
        '',
        'LEFT OUT ON PURPOSE. Credentials: password hashes, second-factor seeds, sealed secrets, API keys and token',
        'hashes. They are not council data and cannot be used anywhere else. schema.json names each column left out.',
        'Bank details, which are council data, are included, so keep this folder as securely as the database itself.',
        problems.length ? `\nPROBLEMS. ${problems.length} item(s) could not be exported; they are listed in manifest.json.` : '',
      ].join('\r\n');
      fs.writeFileSync(path.join(folder, 'README.txt'), readme);
      hashFile('README.txt');
      fs.writeFileSync(path.join(folder, 'manifest.json'), JSON.stringify({ council: councilRow, build: APP_BUILD, madeAt: new Date().toISOString(), tables, rows, files, bytes, problems, sha256: manifest }, null, 2));
      await this.tenant.withUser(council, user, (c) => c.query(
        `UPDATE platform.exit_export SET finished_at=now(), status=$2, tables=$3, rows_written=$4, files_written=$5, bytes_written=$6, problems=$7::jsonb WHERE id=$1`,
        [id, problems.length ? 'finished_with_problems' : 'finished', tables, rows, files, bytes, JSON.stringify(problems.slice(0, 200))]));
    } catch (e: any) {
      await this.tenant.withUser(council, user, (c) => c.query(
        `UPDATE platform.exit_export SET finished_at=now(), status='failed', problems=$2::jsonb WHERE id=$1`,
        [id, JSON.stringify([...problems, { problem: e?.message || String(e) }].slice(0, 200))])).catch(() => {});
      throw e;
    }
  }
}

function quote(ident: string) { return '"' + String(ident).replace(/"/g, '""') + '"'; }
