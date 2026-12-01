/* =============================================================================
 * ON-PLATFORM SENTIMENT (SRV-04, build 44)
 *
 * The engine used when the council's AI provider is off, not set up, or not
 * allowed (the Australian data rule). A word list with weights, negation and
 * intensifiers, scored between -1 and 1, and themes taken from the words a
 * council's residents actually use about services.
 *
 * It is a lexicon scorer and every result produced by it says so ("engine:
 * lexicon"). It reads "not good" as negative and "very slow" as more negative
 * than "slow"; it does not understand sarcasm. That is written on the screen.
 * ===========================================================================*/

const POS: Record<string, number> = {
  good: 2, great: 3, excellent: 3, fantastic: 3, wonderful: 3, amazing: 3, helpful: 2, friendly: 2, quick: 2, fast: 2, prompt: 2,
  easy: 2, simple: 1, clear: 1, polite: 2, professional: 2, efficient: 2, thank: 2, thanks: 2, happy: 2, pleased: 2, satisfied: 2,
  love: 3, lovely: 2, clean: 1, tidy: 1, responsive: 2, resolved: 2, fixed: 2, courteous: 2, kind: 2, impressed: 2, best: 3,
  well: 1, nice: 1, appreciate: 2, appreciated: 2, recommend: 2, smooth: 2, convenient: 2, informative: 1, safe: 1, beautiful: 2,
};
const NEG: Record<string, number> = {
  bad: -2, poor: -2, terrible: -3, awful: -3, horrible: -3, slow: -2, rude: -3, unhelpful: -2, difficult: -2, hard: -1, confusing: -2,
  late: -1, never: -1, ignored: -3, waited: -1, waiting: -1, wait: -1, dirty: -2, broken: -2, unsafe: -2, disappointed: -2, disappointing: -2,
  frustrated: -2, frustrating: -2, angry: -3, useless: -3, worst: -3, complaint: -1, complain: -1, unresolved: -2, nothing: -1,
  delay: -2, delayed: -2, delays: -2, expensive: -1, mess: -2, messy: -2, problem: -1, problems: -1, issue: -1, issues: -1, lost: -2,
  incorrect: -2, wrong: -2, unacceptable: -3, noisy: -1, overgrown: -1, ridiculous: -2, hopeless: -3,
};
const NEGATORS = new Set(['not', 'no', 'never', "didn't", 'didnt', "wasn't", 'wasnt', "isn't", 'isnt', "don't", 'dont', "couldn't", 'couldnt', 'hardly', 'without']);
const BOOST: Record<string, number> = { very: 1.5, really: 1.4, extremely: 1.8, so: 1.3, too: 1.3, incredibly: 1.8, quite: 1.1, slightly: 0.6, bit: 0.7 };

/* Themes: the service words residents use, grouped. A comment can carry
   several. These are the topics a council reports on; a council adds its own
   by editing this list in a later build if it needs to. */
export const THEMES: Array<{ theme: string; words: string[] }> = [
  { theme: 'Staff and courtesy', words: ['staff', 'officer', 'friendly', 'rude', 'polite', 'helpful', 'unhelpful', 'courteous', 'professional', 'manner', 'attitude'] },
  { theme: 'Timeliness', words: ['quick', 'fast', 'slow', 'wait', 'waited', 'waiting', 'delay', 'delayed', 'late', 'prompt', 'time', 'days', 'weeks', 'took'] },
  { theme: 'Communication', words: ['call', 'called', 'email', 'update', 'updates', 'told', 'informed', 'contact', 'phone', 'reply', 'respond', 'response', 'heard', 'communication'] },
  { theme: 'Outcome', words: ['fixed', 'resolved', 'unresolved', 'done', 'outcome', 'result', 'still', 'again', 'repaired', 'completed'] },
  { theme: 'Ease of use', words: ['easy', 'hard', 'difficult', 'confusing', 'simple', 'form', 'website', 'app', 'online', 'portal', 'process'] },
  { theme: 'Cost and fees', words: ['fee', 'fees', 'cost', 'price', 'expensive', 'cheap', 'charge', 'charged', 'rates', 'pay'] },
  { theme: 'Facilities and cleanliness', words: ['clean', 'dirty', 'toilet', 'toilets', 'park', 'pool', 'hall', 'facility', 'facilities', 'tidy', 'mess', 'rubbish', 'bins'] },
  { theme: 'Safety', words: ['safe', 'unsafe', 'danger', 'dangerous', 'hazard', 'lighting', 'footpath', 'pothole', 'trip'] },
];

export type Sentiment = { label: 'positive' | 'neutral' | 'negative'; score: number; themes: string[] };

const words = (t: string) => String(t || '').toLowerCase().replace(/[^a-z'\s]/g, ' ').split(/\s+/).filter(Boolean);

export function themesOf(text: string): string[] {
  const w = new Set(words(text));
  return THEMES.filter((t) => t.words.some((x) => w.has(x))).map((t) => t.theme);
}

export function lexiconSentiment(text: string): Sentiment {
  const w = words(text);
  let total = 0; let hits = 0;
  for (let i = 0; i < w.length; i++) {
    let v = POS[w[i]] ?? NEG[w[i]] ?? 0;
    if (!v) continue;
    hits++;
    const prev = w.slice(Math.max(0, i - 3), i);
    const boost = prev.reduce((m, x) => m * (BOOST[x] || 1), 1);
    v *= boost;
    if (prev.some((x) => NEGATORS.has(x))) v *= -0.75;
    total += v;
  }
  const score = hits ? Math.max(-1, Math.min(1, total / (Math.sqrt(total * total + 15)))) : 0;
  const rounded = Math.round(score * 100) / 100;
  const label = rounded >= 0.15 ? 'positive' : rounded <= -0.15 ? 'negative' : 'neutral';
  return { label, score: rounded, themes: themesOf(text) };
}
