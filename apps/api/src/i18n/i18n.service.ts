import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { TenantService } from '../database/tenant.service';
import { AiService } from '../ai/ai.service';

/* =============================================================================
 * MULTILINGUAL STAFF AND RESIDENT APPS (build 22).
 *
 * The apps show English and ask this service for the person's language. Each
 * screen sends the text it is showing; this service answers with translations
 * for the parts that are the PRODUCT'S OWN WORDING and nothing else.
 *
 * THE CATALOGUE IS THE PRIVACY BOUNDARY. apps/api/i18n/catalogue.json lists
 * every phrase in the product's source (db/gen-i18n-catalogue.js). Text that
 * is not in it (a resident's name, an address, what somebody typed, a
 * reference number) is returned untranslated and is never sent to the AI
 * provider. A phrase with values in it ("Pay invoice {0} in My invoices") is
 * matched as a pattern: the pattern is translated with its {0} kept, and the
 * values are put back afterwards, so the values are never sent either.
 *
 * Translations are made once by the council's configured AI provider (the
 * same one AI intake uses, with its Australian-data setting respected) and
 * kept. A person can correct any translation; a correction is never
 * overwritten. With no provider configured, everything simply stays English.
 * ===========================================================================*/

type Pattern = { key: string; re: RegExp; slots: number[] };
const MAX_TEXTS = 300, MAX_LEN = 1200, BATCH = 40;
/** A run of everything goes in smaller batches, so one long answer is never cut off mid-way. */
const PREFILL_BATCH = 25;
/** A pack's entries, as [English, translation] pairs: an array of { source, translation } or an object keyed by the English. */
function packEntries(j: any): Array<[string, string]> {
  const e = j?.entries;
  if (Array.isArray(e)) return e.filter((x: any) => x && typeof x.source === 'string' && typeof x.translation === 'string').map((x: any) => [x.source, x.translation]);
  if (e && typeof e === 'object') return Object.entries(e).filter(([, v]) => typeof v === 'string') as Array<[string, string]>;
  return [];
}
const hash = (s: string) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 32);
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

@Injectable()
export class I18nService implements OnModuleInit {
  private strings = new Set<string>();
  private patterns: Pattern[] = [];
  /** A heading the app shows in capitals ("MY SERVICES") is the catalogue's own
   *  phrase with its case changed for display; this finds the phrase. */
  private upper = new Map<string, string>();
  private byWord = new Map<string, Pattern[]>();
  private catalogueHash = '';
  private inflight = new Map<string, Promise<string | null>>();
  /* Build 53: where the catalogue came from, or why there is none, so the Languages
     screen can say so instead of showing "0 of 0" and a run that translates nothing. */
  private catalogueFile = '';
  private catalogueProblem = '';
  /** Runs going in THIS server. A language marked running that is not here was
   *  left by a server that stopped, and is shown as stopped, not as going. */
  private runs = new Set<string>();
  private readonly log = new Logger('Languages');

  constructor(private readonly tenant: TenantService, private readonly ai: AiService) {}

  onModuleInit() { this.load(); }
  /** Every place the catalogue may be: beside the build, from where the server
   *  was started, and up the folders from both, so a copy laid out a little
   *  differently (a release folder, a service started elsewhere) still finds it. */
  private catalogueCandidates(): string[] {
    const out: string[] = [];
    for (const start of [__dirname, process.cwd()]) {
      let d = start;
      for (let i = 0; i < 7; i++) {
        out.push(path.join(d, 'i18n', 'catalogue.json'), path.join(d, 'apps', 'api', 'i18n', 'catalogue.json'));
        const up = path.dirname(d); if (up === d) break; d = up;
      }
    }
    if (process.env.LGERP_I18N_CATALOGUE) out.unshift(process.env.LGERP_I18N_CATALOGUE);
    return [...new Set(out)];
  }
  /** With no catalogue, make one from the source that travels in the package
   *  (db/gen-i18n-catalogue.js), once, when the server starts. */
  private generateCatalogue(): string | null {
    for (const start of [__dirname, process.cwd()]) {
      let d = start;
      for (let i = 0; i < 7; i++) {
        const gen = path.join(d, 'db', 'gen-i18n-catalogue.js');
        if (fs.existsSync(gen)) {
          try {
            execFileSync(process.execPath, [gen], { cwd: path.dirname(gen), timeout: 180_000, stdio: 'ignore' });
            const made = path.join(d, 'apps', 'api', 'i18n', 'catalogue.json');
            return fs.existsSync(made) ? made : null;
          } catch (e: any) { this.catalogueProblem = `The list of the product's wording was missing and could not be made again: ${String(e?.message || e).slice(0, 200)}`; return null; }
        }
        const up = path.dirname(d); if (up === d) break; d = up;
      }
    }
    return null;
  }
  private load() {
    let file = this.catalogueCandidates().find((f) => { try { return fs.statSync(f).size > 1000; } catch { return false; } });
    if (!file) file = this.generateCatalogue() || undefined;
    if (!file) {
      this.catalogueProblem = this.catalogueProblem || 'The list of the product\'s wording (apps/api/i18n/catalogue.json) is not in this copy of the system, so there is nothing to translate. On a server that runs the API in a container, deploy this build or later: from build 54 the container carries the list. Elsewhere, copy the whole apps/api/i18n folder from the release package and restart the server.';
      this.log.warn(this.catalogueProblem);
      return;
    }
    let cat: any;
    try { cat = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (e: any) { this.catalogueProblem = `The list of the product's wording at ${file} could not be read: ${String(e?.message || e).slice(0, 200)}`; this.log.warn(this.catalogueProblem); return; }
    this.catalogueFile = file;
    this.catalogueHash = cat.hash || '';
    this.strings = new Set<string>(cat.strings || []);
    for (const k of this.strings) { const u = k.toUpperCase(); if (u !== k && !this.upper.has(u)) this.upper.set(u, k); }
    for (const key of (cat.patterns || []) as string[]) {
      const parts = key.split(/(\{\d+\})/);
      const slots: number[] = [];
      let src = '^';
      for (const p of parts) { const m = /^\{(\d+)\}$/.exec(p); if (m) { slots.push(Number(m[1])); src += '(.+?)'; } else src += esc(p); }
      const pat = { key, re: new RegExp(src + '$', 's'), slots };
      this.patterns.push(pat);
      const word = (key.replace(/\{\d+\}/g, ' ').match(/[A-Za-z]{3,}/g) || []).sort((a, b) => b.length - a.length)[0];
      if (word) { const k = word.toLowerCase(); if (!this.byWord.has(k)) this.byWord.set(k, []); this.byWord.get(k)!.push(pat); }
    }
    this.catalogueProblem = '';
    this.log.log(`Translation catalogue: ${this.strings.size + this.patterns.length} phrases, from ${file}.`);
  }
  catalogueSize() { return { file: this.catalogueFile, problem: this.catalogueProblem, strings: this.strings.size, patterns: this.patterns.length, total: this.strings.size + this.patterns.length, hash: this.catalogueHash }; }

  /** Is this the product's wording? Returns the catalogue key and any values. */
  match(text: string): { key: string; values: string[]; upper?: boolean } | null {
    const t = text.replace(/\s+/g, ' ').trim();
    if (!t || t.length > MAX_LEN || /[\u0000-\u0008]/.test(t)) return null;
    if (this.strings.has(t)) return { key: t, values: [] };
    if (/[A-Z]/.test(t) && t === t.toUpperCase() && this.upper.has(t)) return { key: this.upper.get(t)!, values: [], upper: true };
    const words = new Set((t.match(/[A-Za-z]{3,}/g) || []).map((w) => w.toLowerCase()));
    for (const w of words) {
      for (const p of this.byWord.get(w) || []) {
        const m = p.re.exec(t);
        if (m) { const values: string[] = []; p.slots.forEach((slot, i) => { values[slot] = m[i + 1]; }); return { key: p.key, values }; }
      }
    }
    return null;
  }

  // ---- translation packs (build 58, Changes for Claude version 18) ---------------------
  /* "If I have to run the Translate everything now option for every deployment instance,
     then it becomes a very tedious task." A translation pack is a language's
     translations shipped WITH the build (apps/api/i18n/packs/<code>.json), so every
     server has them the moment it is deployed. The council's own translations (made
     by its AI provider or typed by a person) come first; the pack fills whatever the
     council has not translated. A pack can be exported from one server, where
     Translate everything now has been run once, and imported on any other, or sent
     back to be put in the next build. */
  private packs = new Map<string, Map<string, string>>();
  private packFile(lang: string): string | null {
    if (!/^[a-z]{2}(-[A-Za-z]{2,4})?$/.test(lang)) return null;
    for (const f of this.catalogueCandidates()) {
      const p = path.join(path.dirname(f), 'packs', `${lang}.json`);
      try { if (fs.statSync(p).size > 2) return p; } catch { /* not here */ }
    }
    return null;
  }
  pack(lang: string): Map<string, string> {
    if (this.packs.has(lang)) return this.packs.get(lang)!;
    const m = new Map<string, string>();
    const f = this.packFile(lang);
    if (f) {
      try {
        const j = JSON.parse(fs.readFileSync(f, 'utf8'));
        for (const [k, v] of packEntries(j)) if (v.trim() && this.isCatalogueKey(k)) m.set(k, v);
      } catch (e: any) { this.log.warn(`Translation pack ${f} could not be read: ${e?.message || e}`); }
    }
    this.packs.set(lang, m);
    return m;
  }
  private patternKeys: Set<string> | null = null;
  isCatalogueKey(k: string) {
    if (this.strings.has(k)) return true;
    if (!this.patternKeys) this.patternKeys = new Set(this.patterns.map((p) => p.key));
    return this.patternKeys.has(k);
  }
  /** How many of a pack's phrases this council has not translated itself. */
  private async packExtra(council: string, lang: string): Promise<number> {
    const p = this.pack(lang); if (!p.size) return 0;
    const keys = [...p.keys()].map(hash);
    const [r] = await this.tenant.query<any>(council, `SELECT count(*)::int AS n FROM property.i18n_translation WHERE lang=$1 AND source_hash = ANY($2)`, [lang, keys]).catch(() => [{ n: 0 }]);
    return p.size - (r?.n || 0);
  }
  /** Every translation this server has for a language, the council's own and the pack's, as a pack file. */
  async exportPack(council: string, lang: string) {
    if (lang === 'en') throw new BadRequestException('English needs no translation.');
    const rows = await this.tenant.query<any>(council, `SELECT source_text, translated FROM property.i18n_translation WHERE lang=$1 ORDER BY source_text`, [lang]);
    const all = new Map<string, string>(this.pack(lang));
    for (const r of rows) if (this.isCatalogueKey(r.source_text)) all.set(r.source_text, r.translated);
    /* An array of pairs, not an object keyed by the English, so the shape is the same whatever the wording. */
    const entries = [...all.entries()].map(([source, translation]) => ({ source, translation }));
    return { lang, catalogueHash: this.catalogueHash, made: new Date().toISOString(), count: entries.length, entries };
  }
  /** Put a pack's translations into this council's own. A correction a person typed is never overwritten. */
  async importPack(council: string, user: string | null, lang: string, body: any) {
    if (lang === 'en') throw new BadRequestException('English needs no translation.');
    if (!(await this.tenant.query(council, `SELECT 1 FROM property.i18n_language WHERE code=$1`, [lang])).length) throw new NotFoundException('That language is not offered.');
    if (body?.lang && body.lang !== lang) throw new BadRequestException(`That file is the ${body.lang} pack, not ${lang}.`);
    const entries = packEntries(body).filter(([k, v]) => v.trim() && this.isCatalogueKey(k));
    if (!entries.length) throw new BadRequestException('The file has no translations of this build\'s wording.');
    let added = 0;
    await this.tenant.withUser(council, user, async (c) => {
      for (let i = 0; i < entries.length; i += 500) {
        const chunk = entries.slice(i, i + 500);
        const r = await c.query(
          `INSERT INTO property.i18n_translation (lang, source_hash, source_text, translated, origin, updated_by)
           SELECT $1, x.h, x.s, x.t, 'ai', $5 FROM unnest($2::text[], $3::text[], $4::text[]) AS x(h, s, t)
           ON CONFLICT (lang, source_hash) DO UPDATE SET translated = EXCLUDED.translated, updated_by = EXCLUDED.updated_by, updated_at = now()
            WHERE property.i18n_translation.origin <> 'manual'`,
          [lang, chunk.map(([k]) => hash(k)), chunk.map(([k]) => k), chunk.map(([, v]) => String(v).slice(0, 4000)), user]);
        added += r.rowCount || 0;
      }
    });
    return { lang, imported: added, skipped: entries.length - added };
  }
  /** Translate everything now for every language that is switched on, one after another. */
  async prefillAll(council: string, user: string | null) {
    const langs = await this.tenant.query<any>(council, `SELECT code FROM property.i18n_language WHERE is_enabled AND code <> 'en' ORDER BY sort_order`);
    if (!langs.length) throw new BadRequestException('Switch on at least one language first.');
    const started: string[] = [], problems: string[] = [];
    void (async () => {
      for (const l of langs) {
        try {
          await this.prefill(council, user, l.code);
          started.push(l.code);
          /* one language at a time, so the AI provider is not asked for all of them at once */
          for (let i = 0; i < 24 * 60 && this.runs.has(`${council}|${l.code}`); i++) await new Promise((r) => setTimeout(r, 5000));
        } catch (e: any) { problems.push(`${l.code}: ${e?.message || e}`); if (/AI provider/i.test(String(e?.message))) break; }
      }
    })();
    return { queued: langs.map((l: any) => l.code) };
  }

  // ---- languages ------------------------------------------------------------------
  async languages(council: string, all = false) {
    const rows = await this.tenant.query<any>(council,
      `SELECT code, name, native_name AS "nativeName", flag_code AS "flagCode", rtl, is_enabled AS "isEnabled", sort_order AS "sortOrder", reviewed_at AS "reviewedAt",
              prefill_status AS "prefillStatus", prefill_total AS "prefillTotal", prefill_done AS "prefillDone", prefill_error AS "prefillError",
              (SELECT count(*)::int FROM property.i18n_translation t WHERE t.lang=l.code) AS translated,
              (SELECT count(*)::int FROM property.i18n_translation t WHERE t.lang=l.code AND t.origin='manual') AS corrected
         FROM property.i18n_language l ${all ? '' : 'WHERE is_enabled'} ORDER BY sort_order, name`);
    const size = this.catalogueSize().total;
    for (const r of rows) {
      if (r.prefillStatus === 'running' && !this.runs.has(`${council}|${r.code}`)) {
        const why = 'The translation stopped because the server was restarted while it was running. Press Translate everything now to carry on: what was already translated is kept.';
        await this.tenant.withUser(council, null, (c) => c.query(`UPDATE property.i18n_language SET prefill_status='stopped', prefill_error=$2, updated_at=now() WHERE code=$1 AND prefill_status='running'`, [r.code, why])).catch(() => undefined);
        r.prefillStatus = 'stopped'; r.prefillError = why;
      }
    }
    /* Build 58: the build's own translation pack counts as translated. */
    for (const r of rows) { if (r.code === 'en') continue; const extra = await this.packExtra(council, r.code); r.fromPack = extra; r.translated = Number(r.translated) + extra; }
    return rows.map((r) => ({ ...r, reviewed: !!r.reviewedAt, catalogue: size, catalogueProblem: size ? null : (this.catalogueProblem || 'There is no list of the product\'s wording to translate.') }));
  }
  async publicLanguages(council: string) {
    return (await this.languages(council)).map(({ code, name, nativeName, flagCode, rtl, reviewed }) => ({ code, name, nativeName, flagCode, rtl, reviewed }));
  }
  async saveLanguage(council: string, user: string | null, code: string, dto: any) {
    if (code === 'en' && dto?.isEnabled === false) throw new BadRequestException('English is always offered: it is the language the product is written in.');
    const r = await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE property.i18n_language SET is_enabled = coalesce($2, is_enabled), flag_code = coalesce($5, flag_code),
              reviewed_at = CASE WHEN $3::boolean IS TRUE THEN now() WHEN $3::boolean IS FALSE THEN NULL ELSE reviewed_at END,
              reviewed_by = CASE WHEN $3::boolean IS TRUE THEN $4::uuid WHEN $3::boolean IS FALSE THEN NULL ELSE reviewed_by END, updated_at=now()
        WHERE code=$1 RETURNING code`, [code, typeof dto?.isEnabled === 'boolean' ? dto.isEnabled : null, typeof dto?.reviewed === 'boolean' ? dto.reviewed : null, user,
          /* Build 39: the flag shown beside the language (a two-letter country code, from the set the app carries). */
          typeof dto?.flagCode === 'string' && /^[a-z]{2}$/.test(dto.flagCode) ? dto.flagCode : null]));
    if (!r.rowCount) throw new NotFoundException('That language is not offered.');
    return this.languages(council, true);
  }
  private async enabled(council: string, lang: string) {
    return !!(await this.tenant.query<any>(council, `SELECT 1 FROM property.i18n_language WHERE code=$1 AND is_enabled`, [lang]))[0];
  }

  // ---- translating -----------------------------------------------------------------
  /** Translations for the texts a screen is showing. Text that is not the
   *  product's wording comes back untranslated (absent from the answer). */
  async translate(council: string, lang: string, texts: any[]): Promise<{ lang: string; translations: Record<string, string> }> {
    if (!Array.isArray(texts)) throw new BadRequestException('Send the texts to translate.');
    if (texts.length > MAX_TEXTS) throw new BadRequestException(`At most ${MAX_TEXTS} texts at a time.`);
    if (lang === 'en' || !(await this.enabled(council, lang))) return { lang, translations: {} };
    const wanted = new Map<string, { key: string; values: string[]; upper?: boolean }>();
    for (const raw of texts) { const t = typeof raw === 'string' ? raw : ''; const m = this.match(t); if (m) wanted.set(t, m); }
    if (!wanted.size) return { lang, translations: {} };
    const keys = [...new Set([...wanted.values()].map((m) => m.key))];
    const known = await this.cached(council, lang, keys);
    const missing = keys.filter((k) => !known.has(k));
    if (missing.length) for (const [k, v] of await this.translateKeys(council, lang, missing)) known.set(k, v);
    const out: Record<string, string> = {};
    for (const [text, m] of wanted) {
      const tr = known.get(m.key);
      if (tr == null) continue;
      const filled = m.values.length ? tr.replace(/\{(\d+)\}/g, (_x, n) => m.values[Number(n)] ?? '') : tr;
      out[text] = m.upper ? filled.toLocaleUpperCase(lang) : filled;
    }
    return { lang, translations: out };
  }
  private async cached(council: string, lang: string, keys: string[]) {
    const map = new Map<string, string>();
    if (!keys.length) return map;
    const rows = await this.tenant.query<any>(council, `SELECT source_text, translated FROM property.i18n_translation WHERE lang=$1 AND source_hash = ANY($2)`, [lang, keys.map(hash)]);
    for (const r of rows) map.set(r.source_text, r.translated);
    /* Build 58: what the council has not translated, the build's pack fills. */
    const p = this.pack(lang);
    if (p.size) for (const k of keys) if (!map.has(k) && p.has(k)) map.set(k, p.get(k)!);
    return map;
  }
  /** Translate catalogue keys with the AI provider, in batches, and keep them. */
  private async translateKeys(council: string, lang: string, keys: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const todo: string[] = [];
    const waits: Array<Promise<void>> = [];
    for (const k of keys) {
      const fk = `${council}|${lang}|${k}`;
      const p = this.inflight.get(fk);
      if (p) waits.push(p.then((v) => { if (v != null) out.set(k, v); }));
      else todo.push(k);
    }
    for (let i = 0; i < todo.length; i += BATCH) {
      const batch = todo.slice(i, i + BATCH);
      const job = this.translateBatch(council, lang, batch);
      batch.forEach((k, j) => { const fk = `${council}|${lang}|${k}`; this.inflight.set(fk, job.then((r) => r[j] ?? null).finally(() => this.inflight.delete(fk))); });
      const res = await job;
      batch.forEach((k, j) => { if (res[j] != null) out.set(k, res[j]!); });
    }
    await Promise.all(waits);
    return out;
  }
  private async translateBatch(council: string, lang: string, batch: string[], maxTokens = 4000): Promise<Array<string | null>> {
    const name = (await this.tenant.query<any>(council, `SELECT name FROM property.i18n_language WHERE code=$1`, [lang]))[0]?.name || lang;
    let result: Array<string | null> = batch.map(() => null);
    if (process.env.LGERP_TRANSLATE_STUB === '1') {
      result = batch.map((k) => `⟦${lang}⟧ ${k}`);
    } else {
      const system = `You translate the user interface of local government software used in New South Wales, Australia, from Australian English into ${name}. `
        + 'Translate each item faithfully, in a polite, plain register suitable for residents and council staff. Keep every placeholder such as {0} or {1} exactly as written, and keep numbers, symbols and punctuation. '
        + 'Keep the names of Australian laws, agencies and products as they are. Reply with only a JSON array of strings, the same length and order as the input.';
      try {
        const arr = await this.ai.completeJson<string[]>(council, system, JSON.stringify(batch), { maxTokens });
        if (Array.isArray(arr) && arr.length === batch.length) result = arr.map((t) => (typeof t === 'string' && t.trim() ? t : null));
      } catch { /* no provider, or it failed: the text stays English */ }
    }
    /* A translation that lost or invented a placeholder would put values in the
       wrong place, so it is refused and the English is shown instead. */
    result = result.map((t, i) => {
      if (t == null) return null;
      const want = (batch[i].match(/\{\d+\}/g) || []).sort().join(), got = (t.match(/\{\d+\}/g) || []).sort().join();
      return want === got ? t : null;
    });
    const rows = batch.map((k, i) => [k, result[i]] as const).filter(([, t]) => t != null);
    if (rows.length) {
      await this.tenant.withUser(council, null, (c) => c.query(
        `INSERT INTO property.i18n_translation (lang, source_hash, source_text, translated, origin)
         SELECT $1, h, s, t, 'ai' FROM unnest($2::text[], $3::text[], $4::text[]) AS u(h, s, t)
         ON CONFLICT (lang, source_hash) DO NOTHING`,
        [lang, rows.map(([k]) => hash(k)), rows.map(([k]) => k), rows.map(([, t]) => t)]));
    }
    return result;
  }

  // ---- translate everything now -----------------------------------------------------
  async prefill(council: string, user: string | null, lang: string) {
    if (lang === 'en') throw new BadRequestException('English needs no translation.');
    const l = (await this.tenant.query<any>(council, `SELECT is_enabled, prefill_status FROM property.i18n_language WHERE code=$1`, [lang]))[0];
    if (!l) throw new NotFoundException('That language is not offered.');
    if (l.prefill_status === 'running') throw new BadRequestException('A translation run is already going for this language.');
    if (process.env.LGERP_TRANSLATE_STUB !== '1' && !(await this.ai.isConfigured(council))) throw new BadRequestException('Set up the AI provider (AI Intake Settings) before translating; until then everything stays in English.');
    const all = [...this.strings, ...this.patterns.map((p) => p.key)];
    if (!all.length) throw new BadRequestException(this.catalogueProblem || 'There is no list of the product\'s wording to translate, so nothing was started.');
    const have = new Set((await this.tenant.query<any>(council, `SELECT source_hash FROM property.i18n_translation WHERE lang=$1`, [lang])).map((r) => r.source_hash));
    const packed = this.pack(lang);
    const todo = all.filter((k) => !have.has(hash(k)) && !packed.has(k));
    if (!todo.length) {
      await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.i18n_language SET prefill_status='done', prefill_total=0, prefill_done=0, prefill_error=NULL, updated_at=now() WHERE code=$1`, [lang]));
      return (await this.languages(council, true)).find((x) => x.code === lang);
    }
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.i18n_language SET prefill_status='running', prefill_total=$2, prefill_done=0, prefill_error=NULL, prefill_started_at=now(), updated_at=now() WHERE code=$1`, [lang, todo.length]));
    this.runs.add(`${council}|${lang}`);
    void this.runPrefill(council, user, lang, todo).finally(() => this.runs.delete(`${council}|${lang}`));
    return (await this.languages(council, true)).find((x) => x.code === lang);
  }
  private async runPrefill(council: string, user: string | null, lang: string, todo: string[]) {
    let done = 0, translated = 0, missed = 0, badRun = 0;
    const B = PREFILL_BATCH;
    /* One batch, with a time limit: a provider that never answers would otherwise
       hold the run at "Translating" for ever. */
    const attempt = (batch: string[]) => Promise.race([
      this.translateBatch(council, lang, batch, 8000),
      new Promise<Array<string | null>>((r) => setTimeout(() => r(batch.map(() => null)), 120_000)),
    ]);
    try {
      for (let i = 0; i < todo.length; i += B) {
        const st = (await this.tenant.query<any>(council, `SELECT prefill_status FROM property.i18n_language WHERE code=$1`, [lang]))[0]?.prefill_status;
        if (st !== 'running') return;
        const batch = todo.slice(i, i + B);
        let res = await attempt(batch);
        if (res.every((r) => r == null)) { await new Promise((r) => setTimeout(r, 3000)); res = await attempt(batch); }
        const got = res.filter((r) => r != null).length;
        if (!got) {
          badRun++;
          if (badRun >= 3 || translated === 0) throw new Error(this.ai && !(await this.ai.isConfigured(council)) ? 'The AI provider is no longer set up. Check AI Intake Settings.' : 'The AI provider stopped returning translations (it may be out of credit, rate limited or unreachable). What was translated is kept; check AI Intake Settings, then press Translate everything now to carry on.');
        } else badRun = 0;
        translated += got; missed += batch.length - got;
        done += batch.length;
        await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.i18n_language SET prefill_done=$2, updated_at=now() WHERE code=$1`, [lang, done]));
      }
      await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.i18n_language SET prefill_status='done', prefill_done=$2, prefill_error=$3, updated_at=now() WHERE code=$1`,
        [lang, done, missed ? `${missed} phrase${missed === 1 ? '' : 's'} could not be translated this time and stay in English. Press Translate everything now again to try them.` : null]));
      this.log.log(`${lang}: translated ${translated} of ${todo.length} phrases.`);
    } catch (e: any) {
      await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.i18n_language SET prefill_status='failed', prefill_error=$2, updated_at=now() WHERE code=$1`, [lang, String(e?.message || e).slice(0, 300)])).catch(() => undefined);
    }
  }
  async stopPrefill(council: string, user: string | null, lang: string) {
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.i18n_language SET prefill_status='stopped', updated_at=now() WHERE code=$1 AND prefill_status='running'`, [lang]));
    return (await this.languages(council, true)).find((x) => x.code === lang);
  }

  // ---- corrections -------------------------------------------------------------------
  async listTranslations(council: string, lang: string, q?: string, origin?: string, page = 0) {
    const params: any[] = [lang]; const where = ['lang=$1'];
    if (q && q.trim()) { params.push(`%${q.trim()}%`); where.push(`(source_text ILIKE $${params.length} OR translated ILIKE $${params.length})`); }
    if (origin === 'manual' || origin === 'ai') { params.push(origin); where.push(`origin=$${params.length}`); }
    params.push(Math.max(0, Number(page) || 0) * 100);
    return this.tenant.query<any>(council,
      `SELECT source_hash AS id, source_text AS "sourceText", translated, origin, reviewed, updated_at AS "updatedAt"
         FROM property.i18n_translation WHERE ${where.join(' AND ')} ORDER BY source_text LIMIT 100 OFFSET $${params.length}`, params);
  }
  /** A person's correction. It wins over the AI from now on. */
  async correct(council: string, user: string | null, lang: string, dto: any) {
    if (lang === 'en') throw new BadRequestException('English is the source wording.');
    const source = String(dto?.sourceText || '').replace(/\s+/g, ' ').trim();
    const m = this.match(source);
    if (!m || m.key !== source) throw new BadRequestException('That is not a phrase in the product. Copy the English exactly as the screen shows it.');
    const translated = String(dto?.translated || '').trim();
    if (!translated) throw new BadRequestException('Enter the translation.');
    const want = (source.match(/\{\d+\}/g) || []).sort().join(), got = (translated.match(/\{\d+\}/g) || []).sort().join();
    if (want !== got) throw new BadRequestException(`Keep the placeholders exactly: ${want || 'none'}.`);
    await this.tenant.withUser(council, user, (c) => c.query(
      `INSERT INTO property.i18n_translation (lang, source_hash, source_text, translated, origin, reviewed, updated_by)
       VALUES ($1,$2,$3,$4,'manual',true,$5)
       ON CONFLICT (lang, source_hash) DO UPDATE SET translated=EXCLUDED.translated, origin='manual', reviewed=true, updated_by=EXCLUDED.updated_by, updated_at=now()`,
      [lang, hash(source), source, translated, user]));
    return (await this.listTranslations(council, lang, source)).find((r) => r.sourceText === source);
  }
  async removeTranslation(council: string, user: string | null, lang: string, id: string) {
    await this.tenant.withUser(council, user, (c) => c.query(`DELETE FROM property.i18n_translation WHERE lang=$1 AND source_hash=$2`, [lang, id]));
    return { ok: true };
  }

  // ---- a person's own choice ------------------------------------------------------------
  async staffPreference(council: string, userId: string) {
    return { language: (await this.tenant.query<any>(council, `SELECT preferred_language FROM platform.app_user WHERE id=$1`, [userId]))[0]?.preferred_language || null };
  }
  async setStaffPreference(council: string, userId: string, lang: any) {
    const code = lang == null || lang === '' ? null : String(lang);
    if (code && !(await this.enabled(council, code))) throw new BadRequestException('That language is not offered.');
    await this.tenant.withUser(council, userId, (c) => c.query(`UPDATE platform.app_user SET preferred_language=$2 WHERE id=$1`, [userId, code]));
    return { language: code };
  }
  async residentPreference(council: string, customerId: string) {
    return { language: (await this.tenant.query<any>(council, `SELECT preferred_language FROM property.portal_account WHERE customer_id=$1 ORDER BY created_at LIMIT 1`, [customerId]))[0]?.preferred_language || null };
  }
  async setResidentPreference(council: string, customerId: string, lang: any) {
    const code = lang == null || lang === '' ? null : String(lang);
    if (code && !(await this.enabled(council, code))) throw new BadRequestException('That language is not offered.');
    await this.tenant.withUser(council, null, (c) => c.query(`UPDATE property.portal_account SET preferred_language=$2 WHERE customer_id=$1`, [customerId, code]));
    return { language: code };
  }
}
