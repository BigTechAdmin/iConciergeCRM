import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { assertPublicUrl, fetchPublicText } from '../common/http-client';
import { TenantService } from '../database/tenant.service';
import { PublicHolidaysService } from './public-holidays.service';
import { STATES, StateCode, holidaysFor, toStateCode } from './holiday-rules';

/* =============================================================================
 * PublicHolidaySyncService — the OPTIONAL half, for the days no rule can produce.
 *
 * ---- Why this exists at all, given the rules engine --------------------------
 * holiday-rules.ts computes every STATUTORY Australian public holiday exactly,
 * offline, forever. What it deliberately cannot produce is the PROCLAIMED ones:
 *
 *   • show days — the Brisbane Ekka, the Perth Royal Show, Adelaide, and
 *     Tasmania's eleven district shows, regattas and cups;
 *   • holidays proclaimed for one local government area;
 *   • the Friday before the AFL Grand Final, which the AFL fixture decides;
 *   • one-off proclamations — Victoria's National Day of Mourning on Thursday
 *     22 September 2022 is the worked example, and it was paid at 2.5x under
 *     cl. 22 like any other public holiday.
 *
 * Without this, the only way to get one of those into the register is for
 * somebody to notice and type it. That is a real answer and it is not a good
 * enough one on its own, so a council that CAN reach the internet gets a path.
 *
 * ---- Why it is an IMPORT first and a fetch second ----------------------------
 * The primary mechanism is a file, not a URL, because that works for every
 * council including the ones with no route out. data.gov.au publishes the
 * "Australian Public Holidays Combined Dataset" as a CSV; someone downloads it on
 * any machine with a browser, carries it in, and drops it on the screen. The URL
 * fetch is the same parser with a download in front of it, for councils that
 * would rather not do that.
 *
 * ---- Four rules, so this can never break a pay run --------------------------
 *
 *  1. OFF BY DEFAULT. `settings.publicHolidays.syncEnabled` starts absent, which
 *     is false. Nothing reaches the network until a council switches it on and
 *     supplies the URL themselves.
 *
 *  2. IT NEVER OVERWRITES A COMPUTED OR HAND-ENTERED ROW. An imported row is only
 *     ever CREATED, and only for a (jurisdiction, date, name) the register does
 *     not already have. The statutes we computed are more trustworthy than a CSV,
 *     and a person's decision is more trustworthy than either.
 *
 *  3. IT FAILS INTO "KEEP WHAT WE COMPUTED". Every failure — no network, DNS,
 *     404, a Cloudflare page instead of a CSV, garbage columns — returns a reason
 *     and changes nothing. The register is already correct without it.
 *
 *  4. AN IMPORTED ROW THAT IS NOT STATEWIDE ARRIVES SWITCHED OFF. A Launceston
 *     show day is a public holiday in Launceston and an ordinary Thursday in
 *     Hobart, and the file cannot tell us which council this is. It lands
 *     visible, named, with its region, and `is_observed = false` — so somebody
 *     decides whether this council observes it before it can reach a pay run.
 *     The failure mode is "an officer has to tick a box", not "every outdoor
 *     worker in the state was paid 2.5x for a show they did not have".
 * ===========================================================================*/

/** How long we will wait for the whole download before giving up. */
const FETCH_TIMEOUT_MS = 15_000;
/** A sane ceiling: the whole combined dataset is a few hundred KB. */
const MAX_BYTES = 4 * 1024 * 1024;

export interface SyncSettings {
  syncEnabled: boolean;
  sourceUrl: string;
  lastRunAt: string | null;
  lastResult: string | null;
}

const DEFAULTS: SyncSettings = {
  syncEnabled: false,
  // The canonical dataset, offered as a default so a council that switches this
  // on does not have to go and find it. It is inert until syncEnabled is true.
  sourceUrl: 'https://data.gov.au/data/dataset/australian-holidays-machine-readable-dataset',
  lastRunAt: null,
  lastResult: null,
};

/** One row as the CSV describes it, after parsing. */
interface ImportedRow {
  jurisdiction: StateCode;
  date: string;
  name: string;
  region: string | null;
  /**
   * True when the FILE could not tell us whether this day is statewide or one
   * district's — because it has no Information column at all. Rule 4 at the top
   * of this file is only as good as that column, and the column is the optional
   * one: the header of this dataset has changed shape before, and a file that
   * arrives without it would otherwise land every show day and regatta as a
   * statewide, OBSERVED public holiday. That is the 2.5x error this service was
   * written to avoid, arriving through the front door.
   */
  scopeUnknown?: boolean;
}

@Injectable()
export class PublicHolidaySyncService {
  private readonly log = new Logger(PublicHolidaySyncService.name);

  constructor(
    private readonly tenant: TenantService,
    private readonly holidays: PublicHolidaysService,
  ) {}

  // ===========================================================================
  //  SETTINGS
  // ===========================================================================
  async settings(council: string): Promise<SyncSettings> {
    const rows = await this.tenant.query<{ s: any }>(council,
      `SELECT settings -> 'publicHolidays' AS s FROM platform.council ORDER BY created_at LIMIT 1`);
    const s = rows[0]?.s ?? {};
    return {
      syncEnabled: s.syncEnabled === true,
      sourceUrl: typeof s.sourceUrl === 'string' && s.sourceUrl ? s.sourceUrl : DEFAULTS.sourceUrl,
      lastRunAt: s.lastRunAt ?? null,
      lastResult: s.lastResult ?? null,
    };
  }

  async saveSettings(council: string, user: string | null, dto: any): Promise<SyncSettings> {
    const current = await this.settings(council);
    const next: SyncSettings = {
      ...current,
      syncEnabled: dto?.syncEnabled === true,
      sourceUrl: String(dto?.sourceUrl ?? current.sourceUrl).trim() || DEFAULTS.sourceUrl,
    };
    if (next.syncEnabled) {
      // Checked when it is SAVED as well as when it is used, so an officer who
      // types an address the server will refuse is told at the moment they type
      // it rather than at the next sweep. `assertPublicUrl` is the same guard the
      // knowledge-base importer uses: http(s) only, no embedded credentials, and
      // nothing that resolves onto a private, loopback or link-local address.
      // A council that genuinely mirrors the dataset on its own network turns
      // ALLOW_PRIVATE_URL_FETCH on for the server, which is a decision made by
      // whoever runs it rather than by whoever is signed in.
      await assertPublicUrl(next.sourceUrl);
    }
    await this.write(council, user, next);
    return next;
  }

  private async write(council: string, user: string | null, s: SyncSettings): Promise<void> {
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(
        `UPDATE platform.council
            SET settings = jsonb_set(COALESCE(settings,'{}'::jsonb), '{publicHolidays}', $1::jsonb, true)
          WHERE id = (SELECT id FROM platform.council ORDER BY created_at LIMIT 1)`,
        [JSON.stringify(s)]);
    });
  }

  // ===========================================================================
  //  FETCH (optional, off by default)
  // ===========================================================================
  /**
   * Download the configured dataset and import it. Returns a reason rather than
   * throwing on anything that is about the network or the file — the register is
   * already correct, and a background sweep must not turn a firewall rule into a
   * failed job that somebody has to go and look at.
   */
  async syncNow(council: string, user: string | null): Promise<{ ok: boolean; reason?: string; created?: number; skipped?: number }> {
    const cfg = await this.settings(council);
    if (!cfg.syncEnabled) {
      return { ok: false, reason: 'The optional holiday sync is switched off. Everything in the register was computed from the statutory rules, which does not need it.' };
    }
    let text: string;
    try {
      text = await this.download(cfg.sourceUrl);
    } catch (e: any) {
      const reason = `Could not reach ${cfg.sourceUrl}: ${e?.message ?? e}. Nothing was changed — the computed holidays are unaffected.`;
      await this.write(council, user, { ...cfg, lastRunAt: new Date().toISOString(), lastResult: reason });
      this.log.warn(reason);
      return { ok: false, reason };
    }
    try {
      const result = await this.importCsv(council, user, text);
      const reason = `${result.created} proclaimed holiday(s) added, ${result.skipped} already known.`;
      await this.write(council, user, { ...cfg, lastRunAt: new Date().toISOString(), lastResult: reason });
      return { ok: true, ...result };
    } catch (e: any) {
      const reason = `The file at ${cfg.sourceUrl} was not the expected public-holiday CSV: ${e?.message ?? e}. Nothing was changed.`;
      await this.write(council, user, { ...cfg, lastRunAt: new Date().toISOString(), lastResult: reason });
      return { ok: false, reason };
    }
  }

  /**
   * Download the dataset.
   *
   * This used to be a bare `fetch(url, { redirect: 'follow' })` behind nothing
   * but a `^https?://` string test, and that was an unguarded SSRF: the address
   * is typed by a person on a screen, the server that fetches it is inside a
   * council's network, and the reply is parsed and written into a register that
   * decides what a pay run costs. `http://169.254.169.254/latest/meta-data/`
   * reached the cloud metadata endpoint; `http://127.0.0.1:8080/` reached
   * whatever else the box was running; and because redirects were followed
   * blindly, even an address that passed a check on its FIRST hop could bounce
   * into the private network on its second.
   *
   * `fetchPublicText` is the shared helper that answers all three: every hop
   * validated, the body read incrementally against a ceiling rather than
   * buffered and measured afterwards, and one timeout across the whole exchange.
   */
  private async download(url: string): Promise<string> {
    return fetchPublicText(url, {
      timeoutMs: FETCH_TIMEOUT_MS,
      maxBytes: MAX_BYTES,
      accept: 'text/csv, text/plain;q=0.9, */*;q=0.1',
    });
  }

  // ===========================================================================
  //  IMPORT — the mechanism that works with no internet at all
  // ===========================================================================
  /**
   * Import the data.gov.au "Australian Public Holidays Combined Dataset" CSV, or
   * anything shaped like it. Only creates rows; never touches an existing one.
   */
  async importCsv(council: string, user: string | null, csv: string): Promise<{ created: number; skipped: number; ignored: number; rows: number }> {
    const parsed = this.parse(csv);
    if (!parsed.length) {
      throw new BadRequestException('No holiday rows were found. The file needs a header row with a date column, a holiday-name column and a jurisdiction column.');
    }

    /* Anything the rules already produce is NOT imported. This is the guard that
     * keeps the file from being able to argue with the statute: if the engine
     * computes Christmas Day for NSW in 2027, a CSV row saying the same thing
     * adds nothing, and a CSV row saying something different is not allowed to
     * win. Only the dates no rule produces get through — which is exactly the
     * set this service exists for. */
    const computedKeys = new Set<string>();
    const years = new Set(parsed.map((r) => Number(r.date.slice(0, 4))));
    for (const state of STATES) {
      for (const y of years) {
        if (!Number.isInteger(y) || y < 1900 || y > 2200) continue;
        for (const h of holidaysFor(state, y)) computedKeys.add(`${state}|${h.date}`);
      }
    }

    return this.holidays.asRecompute(council, user, async (c) => {
      let created = 0, skipped = 0, ignored = 0;
      for (const row of parsed) {
        if (computedKeys.has(`${row.jurisdiction}|${row.date}`)) { ignored++; continue; }
        const r = await c.query(
          `INSERT INTO property.public_holiday
             (jurisdiction, holiday_date, name, holiday_kind, source, region, is_observed, note, created_by, updated_by)
           VALUES ($1, $2, $3, $4, 'imported', $5, $6, $7, $8, $8)
           ON CONFLICT DO NOTHING
           RETURNING id`,
          [row.jurisdiction, row.date, row.name,
           row.region ? 'regional' : 'public',
           row.region,
           // Rule 4 at the top of this file: a regional day arrives switched off.
           // And so does EVERY day in a file that has no Information column,
           // because such a file cannot tell a statewide proclamation from a
           // district show day, and the wrong guess costs a council 2.5x a day's
           // outdoor wages for a show nobody had. "An officer has to tick a box"
           // is the failure we want; "everybody was paid double time and a half"
           // is not.
           !row.region && !row.scopeUnknown,
           row.region
             ? `Imported as a ${row.region} holiday. Switch it on if this council observes it — until then it is not paid at the public-holiday rate.`
             : row.scopeUnknown
               ? 'Imported from a file with no "Information" column, so it could not say whether this day is statewide or one district\'s. It has been left switched OFF: check it against the jurisdiction\'s published list and switch it on if this council observes it. Until then it is not paid at the public-holiday rate.'
               : 'Imported from the published dataset because no statutory rule produces it — a proclaimed holiday.',
           user]);
        if (r.rowCount) created++; else skipped++;
      }
      this.log.log(`Public holiday import for ${council}: ${created} created, ${skipped} already present, ${ignored} already covered by the computed rules.`);
      return { created, skipped, ignored, rows: parsed.length };
    });
  }

  /**
   * Tolerant CSV parse. Column names are matched rather than positions, because
   * the dataset's header has changed shape before and a file whose columns moved
   * must fail loudly rather than importing dates into the name column.
   *
   * Dates are accepted as YYYYMMDD (what the dataset publishes) or YYYY-MM-DD.
   * A row whose jurisdiction is not one of the eight is ignored, not an error —
   * that is how a national row or a blank trailing line behaves.
   */
  private parse(csv: string): ImportedRow[] {
    const lines = csv.split(/\r?\n/).filter((l) => l.trim().length);
    if (lines.length < 2) return [];
    const header = this.splitCsvLine(lines[0]).map((h) => h.trim().toLowerCase());
    const find = (...names: string[]) => header.findIndex((h) => names.some((n) => h === n || h.replace(/[^a-z]/g, '') === n));
    const iDate = find('date', 'holidaydate');
    const iName = find('holidayname', 'name', 'holiday');
    const iJur = find('jurisdiction', 'state');
    const iInfo = find('information');
    if (iDate < 0 || iName < 0 || iJur < 0) {
      throw new BadRequestException(`The file's header row is "${lines[0].slice(0, 120)}". It needs columns for the date, the holiday name and the jurisdiction.`);
    }

    const out: ImportedRow[] = [];
    for (const line of lines.slice(1)) {
      const cells = this.splitCsvLine(line);
      const state = toStateCode(cells[iJur]);
      if (!state) continue;
      const raw = (cells[iDate] ?? '').trim();
      const date = /^\d{8}$/.test(raw) ? `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`
        : /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : null;
      const name = (cells[iName] ?? '').trim();
      if (!date || !name) continue;
      // The dataset names the district in the "Information" column for the show
      // days ("Observed in the Launceston region"). It is not structured, so it
      // is kept as text rather than parsed into something that pretends to be.
      const info = iInfo >= 0 ? (cells[iInfo] ?? '').trim() : '';
      const regional = /\b(region|district|show|only|shire|city of|municipal)\b/i.test(info) ? info.slice(0, 200) : null;
      // Rule 4's whole mechanism is that column. If the file does not have it,
      // we do not know that a row is statewide — we only know we were not told
      // otherwise, which is not the same claim and must not be paid as if it
      // were. Every row from such a file is therefore marked as unknown scope
      // and lands switched off. Not an error: the file is still worth importing,
      // it just cannot decide anybody's pay by itself.
      out.push({
        jurisdiction: state, date, name: name.slice(0, 200), region: regional,
        scopeUnknown: iInfo < 0,
      });
    }
    return out;
  }

  /** Splits one CSV line, honouring double-quoted fields with embedded commas. */
  private splitCsvLine(line: string): string[] {
    const out: string[] = [];
    let cur = '', quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quoted) {
        if (ch === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else quoted = false; }
        else cur += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === ',') { out.push(cur); cur = ''; }
      else cur += ch;
    }
    out.push(cur);
    return out;
  }
}
