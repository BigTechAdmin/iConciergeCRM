/* =============================================================================
 * SHOWING THE APP IN THE PERSON'S LANGUAGE (build 22). The same file is used by
 * the staff app and the resident app.
 *
 * The app is written in English. Once a person picks another language, this
 * watches what is on the screen and asks the server for the translation of
 * each piece of text, then shows it in place. The server only translates the
 * product's own wording (see apps/api/src/i18n/i18n.service.ts): a name, an
 * address or anything someone typed comes back unchanged, so it stays exactly
 * as it was. Translations are remembered on the device, so a screen seen once
 * appears in the person's language straight away the next time.
 *
 * Nothing inside an element marked translate="no" is touched, nor form
 * values, code, or anything a person is typing into. Arabic text reads and
 * aligns right to left in its place.
 * ===========================================================================*/
type Lang = { code: string; name: string; nativeName: string; rtl: boolean; reviewed?: boolean; flagCode?: string | null };
type Opts = { base: () => string; council: string; storage?: Storage | null };
const ATTRS = ['placeholder', 'title', 'aria-label', 'alt'];
const SKIP = '[translate="no"], .notranslate, script, style, code, pre, textarea, [contenteditable="true"], [data-no-translate]';
const WORDY = /[A-Za-z]{2,}/;
const MAX_BATCH = 250;

let opts: Opts | null = null;
let lang = 'en';
let rtl = false;
let cache = new Map<string, string>();
const missing = new Set<string>();
const pending = new Set<string>();
const originals = new WeakMap<Node, string>();
const lastSet = new WeakMap<Node, string>();
const attrOriginals = new WeakMap<Element, Record<string, string>>();
const attrLastSet = new WeakMap<Element, Record<string, string>>();
let observer: MutationObserver | null = null;
let timer: any = null;
let languages: Lang[] = [];
const listeners = new Set<(code: string) => void>();

const key = (code: string) => `lg.i18n.${opts?.council || 'x'}.${code}`;
const store = () => { try { return opts?.storage ?? (typeof localStorage !== 'undefined' ? localStorage : null); } catch { return null; } };
function loadCache(code: string) {
  cache = new Map();
  try { const raw = store()?.getItem(key(code)); if (raw) for (const [k, v] of Object.entries(JSON.parse(raw))) cache.set(k, String(v)); } catch { /* a damaged cache is simply rebuilt */ }
}
function saveCache() {
  try {
    const entries = [...cache.entries()].slice(-20000);
    store()?.setItem(key(lang), JSON.stringify(Object.fromEntries(entries)));
  } catch { /* storage full or blocked: translations are fetched again next time */ }
}
const skipped = (el: Element | null) => !el || !!el.closest(SKIP);

function translateText(node: Text) {
  const current = node.nodeValue ?? '';
  if (lastSet.get(node) !== current) originals.set(node, current);   // React (or anything) wrote new English
  const original = originals.get(node) ?? current;
  if (lang === 'en') { if (current !== original) { node.nodeValue = original; lastSet.set(node, original); } return; }
  const t = original.replace(/\s+/g, ' ').trim();
  if (!t || !WORDY.test(t) || skipped(node.parentElement)) return;
  const tr = cache.get(t);
  if (tr !== undefined) {
    const lead = original.match(/^\s*/)![0], trail = original.match(/\s*$/)![0];
    const next = lead + tr + trail;
    if (current !== next) { node.nodeValue = next; lastSet.set(node, next); }
  } else if (!missing.has(t)) pending.add(t);
}
function translateAttrs(el: Element) {
  if (skipped(el)) return;
  const orig = attrOriginals.get(el) || {}; const last = attrLastSet.get(el) || {};
  for (const a of ATTRS) {
    const cur = el.getAttribute(a);
    if (cur == null) continue;
    if (last[a] !== cur) orig[a] = cur;
    const o = orig[a] ?? cur;
    let next = o;
    if (lang !== 'en') {
      const t = o.replace(/\s+/g, ' ').trim();
      if (t && WORDY.test(t)) { const tr = cache.get(t); if (tr !== undefined) next = tr; else if (!missing.has(t)) pending.add(t); }
    }
    if (next !== cur) { el.setAttribute(a, next); last[a] = next; }
  }
  attrOriginals.set(el, orig); attrLastSet.set(el, last);
}
function walk(root: Node) {
  if (root.nodeType === 3) { translateText(root as Text); return; }
  if (root.nodeType !== 1 && root.nodeType !== 9 && root.nodeType !== 11) return;
  if (root.nodeType === 1) { const el = root as Element; if (el.matches(SKIP)) return; translateAttrs(el); }
  const w = document.createTreeWalker(root, 5 /* SHOW_ELEMENT | SHOW_TEXT */, {
    acceptNode: (n) => (n.nodeType === 1 && (n as Element).matches(SKIP) ? 2 /* REJECT */ : 1 /* ACCEPT */),
  });
  let n: Node | null = w.nextNode();
  while (n) { if (n.nodeType === 3) translateText(n as Text); else translateAttrs(n as Element); n = w.nextNode(); }
}
function schedule() {
  if (timer || !pending.size || lang === 'en') return;
  timer = setTimeout(flush, 120);
}
async function flush() {
  timer = null;
  if (!opts || lang === 'en' || !pending.size) return;
  const texts = [...pending].slice(0, MAX_BATCH);
  texts.forEach((t) => pending.delete(t));
  const asked = lang;
  try {
    const r = await fetch(`${opts.base()}/api/i18n/translate`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Council-Code': opts.council }, body: JSON.stringify({ lang: asked, texts }) });
    if (!r.ok) throw new Error(String(r.status));
    const j = await r.json();
    if (asked !== lang) return;
    const got = j?.translations || {};
    for (const t of texts) { if (typeof got[t] === 'string') cache.set(t, got[t]); else missing.add(t); }
    saveCache();
    walk(document.body);
  } catch {
    /* The server could not be reached or the provider failed: the English stays,
       and these are asked for again the next time they appear. */
  }
  if (pending.size) schedule();
}
function observe() {
  if (observer || typeof MutationObserver === 'undefined') return;
  observer = new MutationObserver((records) => {
    if (lang === 'en' && !records.length) return;
    for (const m of records) {
      if (m.type === 'characterData') translateText(m.target as Text);
      else if (m.type === 'attributes') translateAttrs(m.target as Element);
      else m.addedNodes.forEach((n) => walk(n));
    }
    schedule();
  });
  observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
}

/** Start watching the page. Call once, as early as possible. */
export function startTranslation(o: Opts) {
  opts = o;
  if (typeof document === 'undefined') return;
  const saved = (() => { try { return store()?.getItem(`lg.i18n.${o.council}.lang`) || null; } catch { return null; } })();
  fetch(`${o.base()}/api/i18n/languages`, { headers: { 'X-Council-Code': o.council } }).then((r) => (r.ok ? r.json() : [])).then((ls: Lang[]) => {
    languages = Array.isArray(ls) ? ls : [];
    listeners.forEach((f) => f(lang));
    if (saved && saved !== 'en') setLanguage(saved, { remember: false });
  }).catch(() => undefined);
  observe();
}
/** Ask the server again which languages are offered (a picker calls this). */
export async function refreshLanguages(): Promise<Lang[]> {
  if (!opts) return languages;
  try { const r = await fetch(`${opts.base()}/api/i18n/languages`, { headers: { 'X-Council-Code': opts.council } }); if (r.ok) { const ls = await r.json(); if (Array.isArray(ls)) languages = ls; } } catch { /* keep what we had */ }
  listeners.forEach((f) => f(lang));
  return languages;
}
/** The languages the council offers. */
export function offeredLanguages(): Lang[] { return languages; }
export function currentLanguage() { return lang; }
export function onLanguageChange(f: (code: string) => void) { listeners.add(f); return () => { listeners.delete(f); }; }
/** Show the app in this language. 'en' puts the English back. */
export function setLanguage(code: string, o: { remember?: boolean } = {}) {
  const l = code === 'en' ? { code: 'en', rtl: false } : languages.find((x) => x.code === code);
  if (!l) return false;
  lang = l.code; rtl = !!l.rtl;
  missing.clear(); pending.clear();
  if (lang !== 'en') loadCache(lang); else cache = new Map();
  try { if (o.remember !== false && opts) store()?.setItem(`lg.i18n.${opts.council}.lang`, lang); } catch { /* not remembered on this device */ }
  if (typeof document !== 'undefined') {
    document.documentElement.lang = lang === 'zh-Hans' ? 'zh-CN' : lang === 'zh-Hant' ? 'zh-TW' : lang;
    /* Right to left is applied to the TEXT, not the page: each paragraph takes
       the direction of its own script, so Arabic reads and aligns right to left
       inside its box while the screen keeps its layout and a reference number
       or an English name beside it stays as it is. */
    if (rtl) document.documentElement.setAttribute('data-lg-rtl', '1'); else document.documentElement.removeAttribute('data-lg-rtl');
    walk(document.body); schedule();
  }
  listeners.forEach((f) => f(lang));
  return true;
}
