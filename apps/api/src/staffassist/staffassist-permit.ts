/* =============================================================================
 * A PERMIT ASKED FOR IN SO MANY WORDS (build 25).
 *
 * "create a filming application for customer Gloria Jean", "lodge a skip bin
 * permit for Sam Smith", "new busking permit". Finds the switched-on permit type
 * the officer named, forgiving a typo ("filiming"), and the customer they named,
 * so Ask iConcierge can open Lodge a permit with the type chosen and the
 * customer searched for. It reads only the names of permit types; it never looks
 * a customer up: the name is typed into the form's own customer search, and the
 * officer picks the right person.
 * ===========================================================================*/
export type Prefill = { permitType: string | null; customer: string | null };

const STOP = new Set(['permit', 'permits', 'application', 'applications', 'approval', 'licence', 'license', 'new', 'create', 'lodge', 'apply', 'for', 'the', 'and',
  'customer', 'resident', 'ratepayer', 'with', 'from', 'into', 'onto', 'public', 'land', 'road', 'roads', 'council', 'activity', 'other']);
const ASKS = /\b(permit|application|approval|licen[cs]e)\b/i;
const VERB = /\b(create|new|lodge|raise|start|add|make|apply|issue|book|set ?up|enter|record)\b/i;

const lev = (a: string, b: string) => {
  const m = a.length, n = b.length; if (!m) return n; if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
};
const tokens = (s: string) => (s.toLowerCase().match(/\p{L}{3,}/gu) || []);
const stem = (w: string) => w.replace(/(ing|ers|er|es|s)$/, '');
/** Two words are the same word, allowing a slip of the keyboard. */
const same = (a: string, b: string) => {
  if (a === b || stem(a) === stem(b)) return true;
  const len = Math.min(a.length, b.length);
  if (len < 4) return false;
  return lev(a, b) <= 1 || lev(stem(a), stem(b)) <= 1;
};

/** The customer named after "for": "for customer Gloria Jean", "for Sam Smith". */
export function customerFrom(message: string): string | null {
  const m = message.match(/\bfor\s+(?:the\s+)?(?:customer|resident|ratepayer|applicant|owner)?\s*(\p{L}[\p{L}'’-]+(?:\s+\p{L}[\p{L}'’-]+){0,3})\s*[.!?]?\s*$/iu);
  if (!m) return null;
  const name = m[1].trim();
  if (/^(a|an|the|me|my|it|this|that|them|him|her|us)$/i.test(name) || STOP.has(name.toLowerCase())) return null;
  return name.split(/\s+/).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

/** The permit type the officer means, and the customer, or null when the
 *  request is not a permit asked for in so many words. */
export function permitPrefill(message: string, typeNames: string[]): Prefill | null {
  /* The customer's name is not part of the permit asked for. */
  const customer = customerFrom(message);
  const said = tokens(customer ? message.slice(0, message.toLowerCase().lastIndexOf(customer.toLowerCase().split(' ')[0])) : message).filter((w) => !STOP.has(w));
  let best: { name: string; score: number } | null = null;
  for (const name of typeNames) {
    /* "Busking / street performance" is asked for as either half. */
    for (const part of name.split(/\s*\/\s*/)) {
      const words = tokens(part).filter((w) => !STOP.has(w));
      if (!words.length) continue;
      const hits = words.filter((w) => said.some((s) => same(s, w))).length;
      // All of a part's distinctive words, or at least half of a longer part.
      if (!hits || (hits < words.length && (words.length < 2 || hits * 2 < words.length))) continue;
      const score = hits / words.length + hits * 0.01;
      if (!best || score > best.score) best = { name, score };
    }
  }
  /* Only a request that names a permit, application, approval or licence, and
     asks for one to be made: "add a new street" is not a street stall permit. */
  if (!ASKS.test(message) || !VERB.test(message)) return null;
  /* A parking permit is its own register, with its own screen. */
  if (/\bparking\b/i.test(message)) return null;
  return { permitType: best ? best.name : null, customer };
}
