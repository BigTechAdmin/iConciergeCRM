import { Injectable } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { CacheService, CACHE_NS, CACHE_TTL } from '../common/cache.service';
import { SECRET, secrets } from '../identity/secret-store';
import { AI_BREAKER } from '../servicerequests/ai.breaker';
import { assertConfiguredUrl } from '../common/http-client';

/**
 * THE ONE PLACE THIS PRODUCT TALKS TO A LANGUAGE MODEL.
 *
 * ============================== WHY IT EXISTS ================================
 *
 * It used to be a method on SrService, and everything that wanted a model call
 * either injected SrService or wrote its own. The knowledge base wrote its own,
 * and the result is the clearest argument for this file that could be asked for:
 *
 *   KbService.llmBodies read `sr_ai_config` directly and POSTed an
 *   OpenAI-compatible chat-completions body to whatever endpoint it found. The
 *   configured default for this product is ANTHROPIC. So on a council running
 *   the recommended configuration, "generate an article from this page" called
 *   Anthropic with an OpenAI request, got a 4xx, returned null, and silently
 *   fell back to the heuristic - for ever, with no error anywhere, because the
 *   fallback is a legitimate outcome and looks like one.
 *
 * It also had no circuit breaker and no shared timeout, so a provider outage
 * cost a staff member twenty seconds per attempt while the resident intake path
 * beside it was failing instantly and correctly.
 *
 * Two copies of an integration do not drift because somebody was careless. They
 * drift because one of them is the one people remember to change.
 *
 * ================================ THE RULES ==================================
 *
 * Unchanged from the original, and they are the reason every caller can treat
 * this as optional:
 *
 *   it NEVER throws. Missing key, provider down, malformed reply, breaker open
 *   - all of them are `null`, which every caller already handles by doing the
 *   on-device thing instead. An AI feature that can fail a council's work is a
 *   liability; one that quietly stops helping is an inconvenience.
 *
 *   it speaks BOTH protocols. Anthropic's Messages API for provider
 *   'anthropic', and OpenAI-compatible chat completions for everything else.
 *
 *   the key is read through the sealed secret store, per call, and never cached
 *   in plaintext.
 */
/** Build 27: an optional set of images shown to the model with the prompt, for
 *  reading a report from a photo. Base64 without the data: prefix. */
export type AiOpts = { maxTokens?: number; images?: Array<{ mediaType: string; dataBase64: string }>; model?: string; timeoutMs?: number };

/* Models known NOT to read images (build 28, 20 November: a photo read on a
 * council whose settings named claude-3-5-haiku-latest). For a photo the product
 * then uses PHOTO_FALLBACK for that provider, unless the council has named a
 * photo model of its own in AI Intake Settings. */
const TEXT_ONLY_MODELS = [/^claude-3-5-haiku/i, /^gpt-3\.5/i];
const PHOTO_FALLBACK: Record<string, string> = { anthropic: 'claude-haiku-5-5', openai: 'gpt-4o-mini' };
/** Build 39: the model used when none is named. Claude Haiku 5.5 is the fastest and least
 *  expensive current Claude model, and it reads both a sentence and a photo. */
export const DEFAULT_MODEL: Record<string, string> = { anthropic: 'claude-haiku-5-5', openai: 'gpt-4o-mini' };
/** Build 39: the Claude models offered in AI intake settings when the provider's own list cannot be
 *  read (no key yet, or no network). The provider's list (GET /v1/models) is used when it can be. */
export const CLAUDE_MODELS: Array<{ id: string; name: string; note: string }> = [
  { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', note: 'Fastest and least expensive; reads sentences and photos. Recommended.' },
  { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', note: 'More capable, slower and dearer.' },
  { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', note: 'Most capable of the three, slowest and dearest.' },
];

@Injectable()
export class AiService {
  constructor(private readonly tenant: TenantService, private readonly cache: CacheService) {}

  /* WHY THE LAST CALL FAILED, per council, for five minutes (build 28). Every
     failure here is still null to the caller, which is what keeps AI optional;
     this only lets a screen say WHY it fell back, instead of one sentence for
     every cause. Never holds the key or the prompt: a status and the
     provider's own short message. */
  private failures = new Map<string, { at: number; message: string }>();
  private noteFailure(council: string, message: string) { this.failures.set(council, { at: Date.now(), message: message.slice(0, 300) }); }
  lastFailure(council: string): string | null { const f = this.failures.get(council); return f && Date.now() - f.at < 5 * 60_000 ? f.message : null; }

  /* THE LAST PHOTO READ (build 37), kept in its own one-row table so the AI
     settings screen can say what happened to the last real photo, not only to
     the test image. Best effort: a failure to record it changes nothing. */
  async recordPhoto(council: string, r: { ok: boolean; detail: string | null; model: string | null; seconds: number; bytes: number }) {
    await this.tenant.query(council,
      `INSERT INTO property.sr_ai_last_photo (id, read_at, ok, detail, model, seconds, bytes) VALUES (1, now(), $1, $2, $3, $4, $5)
       ON CONFLICT (id) DO UPDATE SET read_at = now(), ok = EXCLUDED.ok, detail = EXCLUDED.detail, model = EXCLUDED.model, seconds = EXCLUDED.seconds, bytes = EXCLUDED.bytes`,
      [r.ok, r.detail ? r.detail.slice(0, 400) : null, r.model, Math.round(r.seconds * 10) / 10, r.bytes]).catch(() => undefined);
  }
  async lastPhoto(council: string) {
    return (await this.tenant.query<any>(council, `SELECT read_at AS "readAt", ok, detail, model, seconds, bytes FROM property.sr_ai_last_photo WHERE id = 1`).catch(() => []))[0] || null;
  }
  async photoModel(council: string): Promise<string | null> { const cfg = await this.config(council).catch(() => null); return cfg ? this.photoModelFor(cfg) : null; }

  /** The model a photo is read with: the council's photo model, else its model
   *  unless that one cannot read images. */
  photoModelFor(cfg: any): string | null {
    if (cfg?.photoModel) return String(cfg.photoModel);
    const provider = String(cfg?.provider || '').toLowerCase();
    const model = String(cfg?.model || '');
    if (!model || TEXT_ONLY_MODELS.some((re) => re.test(model))) return PHOTO_FALLBACK[provider] || model || null;
    return model;
  }

  /** Whether AI can be used for this council, and if not, exactly why, in words
   *  an administrator can act on. */
  async diagnose(council: string): Promise<{ ok: boolean; reason: string | null; provider: string | null; model: string | null; photoModel: string | null }> {
    const cfg = await this.config(council).catch(() => null);
    const provider = cfg ? String(cfg.provider || '') : null;
    const out = (ok: boolean, reason: string | null) => ({ ok, reason, provider, model: cfg?.model || null, photoModel: cfg ? this.photoModelFor(cfg) : null });
    if (!cfg) return out(false, 'AI Intake Settings have never been saved on this server.');
    if (cfg.enabled === false) return out(false, 'AI is switched off in AI Intake Settings.');
    if (!provider || provider.toLowerCase() === 'builtin') return out(false, 'AI Intake Settings have the provider set to Built-in, so no AI service is called. Choose Anthropic (Claude) or another provider.');
    if (cfg.requireAustralia === true && cfg.dataRegion !== 'au') return out(false, 'AI governance is set to use only an Australian-hosted provider, and this provider is not marked as keeping data in Australia, so nothing is sent.');
    const key = await secrets.readOrNull(this.tenant, council, SECRET.aiApiKey(council), cfg.apiKey).catch(() => null);
    if (!key) return out(false, 'No API key can be read on this server. Either none was saved, or it was saved on another server (keys are sealed to the server they were entered on). Enter the key again in AI Intake Settings.');
    if (String(AI_BREAKER.state) === 'open') return out(false, 'AI calls are paused for a short while after several failed in a row. ' + (this.lastFailure(council) ? `The last failure: ${this.lastFailure(council)}.` : ''));
    return out(true, null);
  }

  /** Is a model configured and switched on for this council? Lets a screen say
   *  "AI is not configured" instead of offering a button that does nothing. */
  async isConfigured(council: string): Promise<boolean> {
    const cfg = await this.config(council);
    if (!cfg || cfg.enabled === false) return false;
    if (cfg.requireAustralia === true && cfg.dataRegion !== 'au') return false;
    return !!(await secrets.readOrNull(this.tenant, council, SECRET.aiApiKey(council), cfg.apiKey));
  }

  /** Build 39: the Claude models this council's key can use, for the Model list in AI intake
   *  settings. Read from the provider (GET /v1/models beside the messages endpoint) when a key is
   *  stored and the provider answers; otherwise the current models this build knows about. Never
   *  returns the key. */
  async listModels(council: string): Promise<{ source: 'provider' | 'built-in'; models: Array<{ id: string; name: string; note: string | null }>; recommended: string }> {
    const fallback = { source: 'built-in' as const, models: CLAUDE_MODELS.map((m) => ({ ...m })), recommended: DEFAULT_MODEL.anthropic };
    const cfg = await this.config(council).catch(() => null);
    if (!cfg || String(cfg.provider || 'anthropic').toLowerCase() !== 'anthropic') return fallback;
    const apiKey = await secrets.readOrNull(this.tenant, council, SECRET.aiApiKey(council), cfg.apiKey).catch(() => null);
    if (!apiKey) return fallback;
    const endpoint = String(cfg.endpoint || 'https://api.anthropic.com/v1/messages').replace(/\/messages\/?$/, '/models');
    try {
      await assertConfiguredUrl(endpoint, 'AI provider', { requireHttps: true });
      const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 8000);
      const res = await fetch(`${endpoint}?limit=100`, { signal: ctl.signal, headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' } }).finally(() => clearTimeout(t));
      if (!res.ok) return fallback;
      const data: any = await res.json();
      const known = new Map(CLAUDE_MODELS.map((m) => [m.id, m]));
      const models = (Array.isArray(data?.data) ? data.data : []).filter((m: any) => typeof m?.id === 'string')
        .map((m: any) => ({ id: m.id, name: String(m.display_name || m.id), note: known.get(m.id)?.note || null }));
      return models.length ? { source: 'provider', models, recommended: models.some((m: any) => m.id === DEFAULT_MODEL.anthropic) ? DEFAULT_MODEL.anthropic : models[models.length - 1].id } : fallback;
    } catch { return fallback; }
  }

  private config(council: string) {
    // The configuration row was re-read from the database on EVERY call, and the
    // resident ai-create path makes two calls — so one submission cost two extra
    // queries for a row that only changes when an administrator edits a settings
    // screen. Cached, with saveAiConfig bumping the signal so a change still
    // takes effect promptly across every instance.
    return this.cache.wrap<any>(council, CACHE_NS.AI_CONFIG, 'row', CACHE_TTL.aiConfig, async () =>
      (await this.tenant.query<any>(council,
        `SELECT enabled, provider, endpoint, api_key AS "apiKey", model, photo_model AS "photoModel", data_region AS "dataRegion", require_australia AS "requireAustralia" FROM property.sr_ai_config WHERE id=1`))[0] ?? null);
  }

  /**
   * A single best-effort chat completion against the council's configured
   * language model. Returns the assistant's text, or null on any problem.
   * Never throws.
   */
  async complete(council: string, system: string, user: string, opts: AiOpts = {}): Promise<string | null> {
    const cfg = await this.config(council);
    if (!cfg || cfg.enabled === false) return null;
    if (String(cfg.provider || '').toLowerCase() === 'builtin') return null;
    /* ML-44 (13e): with "only an Australian-hosted provider" on, nothing is
       sent unless the provider is declared as keeping the data in Australia.
       Returning null is the no-AI path every caller already handles. */
    if (cfg.requireAustralia === true && cfg.dataRegion !== 'au') return null;
    const provider = String(cfg.provider || '').toLowerCase();
    /*
     * The cache holds the row as stored — ciphertext — and the decryption
     * happens per call. AES-GCM on a forty-character string is a few
     * microseconds against a network call that is about to take up to twelve
     * seconds, and keeping the plaintext out of a process-wide cache that is
     * also read by the knowledge base is worth far more than that.
     *
     * `readOrNull`, so a key that cannot be decrypted means "no key", which is
     * the state this path is already designed around: this returns null and
     * every caller falls back to on-device logic. A resident's request is still
     * categorised; it is just categorised the way an install with no AI
     * configured categorises it.
     */
    const apiKey = await secrets.readOrNull(this.tenant, council, SECRET.aiApiKey(council), cfg.apiKey);
    if (!apiKey) return null;

    /**
     * Guard the outbound call with the shared breaker.
     *
     * The failure this fixes is specific. When the provider is DOWN, every
     * resident submission still paid the full timeout before falling back to the
     * on-device matcher — and on the ai-create path that timeout is paid twice,
     * serially, so roughly 24 seconds of waiting to reach an answer the system
     * could have produced immediately. Once the breaker opens the fallback is
     * instant, and the concurrency cap stops a burst from opening an unbounded
     * number of billable calls.
     *
     * `run` returns null when it short-circuits or when concurrency is
     * exhausted — exactly the value every caller already treats as "no answer,
     * use on-device logic" — so nothing downstream changes.
     */
    if (String(AI_BREAKER.state) === 'open') this.noteFailure(council, 'AI calls are paused for a short while after several failed in a row');
    return AI_BREAKER.run(() => this.call(council, cfg, provider, apiKey, system, user, opts));
  }

  /**
   * Ask for JSON and get an object back, or null.
   *
   * Every caller that wants structured output was doing the same three things by
   * hand: strip the ``` fence a model likes to add, JSON.parse, and swallow the
   * SyntaxError. Two of them forgot the fence. A model that answers with prose
   * around the JSON is normal, not exceptional, so the braces are located rather
   * than assumed to be at the ends.
   */
  async completeJson<T = any>(council: string, system: string, user: string, opts: AiOpts = {}): Promise<T | null> {
    const raw = await this.complete(council, system, user, opts);
    if (!raw) return null;
    const s = String(raw).replace(/```json|```/g, '').trim();
    const start = s.search(/[[{]/);
    if (start < 0) return null;
    const open = s[start];
    const close = open === '[' ? ']' : '}';
    const end = s.lastIndexOf(close);
    if (end <= start) return null;
    try { return JSON.parse(s.slice(start, end + 1)) as T; } catch { return null; }
  }

  /**
   * The raw provider call. Returns null on any problem rather than throwing, so
   * callers degrade gracefully — which is also why it has to report failures to
   * the breaker explicitly: a method that swallows its own errors would
   * otherwise never trip one.
   */
  private async call(council: string, cfg: any, provider: string, apiKey: string, system: string, user: string, opts: AiOpts): Promise<string | null> {
    const model = opts.model || (opts.images?.length ? this.photoModelFor(cfg) : null) || cfg.model;
    /* The provider's own short answer when it refuses, kept for diagnose(). */
    const refused = async (res: any) => { let msg = ''; try { const t = await res.text(); try { const j = JSON.parse(t); msg = j?.error?.message || j?.message || ''; } catch { msg = t.slice(0, 160); } } catch { /* nothing to read */ } this.noteFailure(council, `the AI service refused the request (HTTP ${res.status}${msg ? `: ${msg}` : ''}) using model ${model || 'the default'}`); return fail(); };
    const maxTokens = opts.maxTokens || 1024;
    const ctl = new AbortController();
    /* Build 37: a photo takes far longer than a sentence (the image is uploaded,
       then read), and twelve seconds was cutting every real photo off while the
       one-pixel test image passed. Photos get AI_PHOTO_TIMEOUT_MS, 45 seconds. */
    const limitMs = opts.timeoutMs ?? (opts.images?.length ? Number(process.env.AI_PHOTO_TIMEOUT_MS ?? 45_000) : Number(process.env.AI_TIMEOUT_MS ?? 12_000));
    const timer = setTimeout(() => ctl.abort(), limitMs);
    const fetch = (globalThis as any).fetch;
    const fail = () => { AI_BREAKER.recordFailure(); return null; };
    try {
      /* Beside the secret, not only on the settings screen: the stored value can
         reach that column without passing through saveAiConfig, and what leaves
         here is the council's plaintext API key. A refusal is a failed AI call,
         which this path already degrades from gracefully, rather than an
         exfiltration. */
      if (cfg.endpoint) await assertConfiguredUrl(String(cfg.endpoint), 'AI provider', { requireHttps: true });
      if (provider === 'anthropic') {
        const endpoint = cfg.endpoint || 'https://api.anthropic.com/v1/messages';
        const res = await fetch(endpoint, {
          method: 'POST', signal: ctl.signal,
          headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
          /* Build 39 (Changes for Claude version 9): no temperature, top_p or top_k. Current Claude
             models refuse them ("`temperature` is deprecated for this model", HTTP 400), which
             stopped both reading a sentence and reading a photo. The model's own defaults are used. */
          body: JSON.stringify({ model: model || DEFAULT_MODEL.anthropic, max_tokens: maxTokens,
            system, messages: [{ role: 'user', content: opts.images?.length
              ? [...opts.images.map((im) => ({ type: 'image', source: { type: 'base64', media_type: im.mediaType, data: im.dataBase64 } })), { type: 'text', text: user }]
              : user }] }),
        });
        if (!res.ok) return refused(res);
        const data = await res.json();
        // content is an array of blocks; concatenate any text blocks.
        const text = Array.isArray(data?.content) ? data.content.filter((b: any) => b?.type === 'text').map((b: any) => b.text).join('') : '';
        return text || null;
      }
      // OpenAI-compatible (openai / azure / custom).
      const endpoint = cfg.endpoint || 'https://api.openai.com/v1/chat/completions';
      const res = await fetch(endpoint, {
        method: 'POST', signal: ctl.signal,
        /* Azure OpenAI (for example in Australia East) takes its key as api-key, not a bearer token. */
        headers: provider === 'azure' ? { 'Content-Type': 'application/json', 'api-key': apiKey } : { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({ model: model || DEFAULT_MODEL.openai, max_tokens: maxTokens,
          messages: [{ role: 'system', content: system }, { role: 'user', content: opts.images?.length
            ? [{ type: 'text', text: user }, ...opts.images.map((im) => ({ type: 'image_url', image_url: { url: `data:${im.mediaType};base64,${im.dataBase64}` } }))]
            : user }] }),
      });
      if (!res.ok) return refused(res);
      const data = await res.json();
      return data?.choices?.[0]?.message?.content || null;
    } catch (e: any) {
      this.noteFailure(council, e?.name === 'AbortError' ? `the AI service did not answer within ${Math.round(limitMs / 1000)} seconds` : `the AI service could not be reached (${String(e?.message || e).slice(0, 120)})`);
      return fail();
    } finally { clearTimeout(timer); }
  }
}
