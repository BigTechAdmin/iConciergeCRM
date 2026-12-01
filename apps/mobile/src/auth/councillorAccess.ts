import { useEffect, useState } from 'react';
import { ApiError } from '../api/client';
import { portal } from '../api/portal';
import { useAuth } from './AuthContext';

/* =============================================================================
 * "Am I a serving councillor?" asked once, of the only thing that knows.
 *
 * WHY THE ACCOUNT FLAG IS NOT THE ANSWER
 * --------------------------------------
 * `account.isCouncillor` is what the Councillor Requests section is hidden on,
 * and for that section it is exactly right: those endpoints check the same flag.
 * The governance endpoints check something narrower. CouncillorService.require
 * wants the flag AND a row in the elected members register that is active AND a
 * term that has not ended. A member whose term finished last month still has the
 * flag on their customer record, still has their own past requests, and has no
 * papers. Offering them a "My Meetings" entry that answers 403 on every screen
 * would be the app telling them their term is still running.
 *
 * SO THE SERVER IS ASKED, ONCE
 * ----------------------------
 * One GET of councillor/meetings per signed-in session, and only for an account
 * the flag is already set on. That pre-filter is not a guess: `require` checks
 * the same flag first, so an account without it would be refused anyway, and
 * every ordinary resident therefore makes no extra call at all. The other four
 * routes are not probed, because all five run the identical entitlement check
 * and a second question would only get the same answer twice.
 *
 * WHAT IS KEPT, AND WHAT IS NOT
 * -----------------------------
 * A verdict. Nothing else. The meetings the probe loaded are thrown away and
 * every screen fetches its own, because the resident app deliberately holds no
 * read cache (see util/connectivity.ts for the same decision about offline) and
 * a meeting pack is the last thing that should start being an exception.
 *
 * The verdict belongs to the token it was obtained with, so signing out and back
 * in as somebody else starts from nothing rather than inheriting a stranger's
 * answer. A probe that fails for any reason OTHER than a refusal leaves the
 * verdict unknown and retryable: a councillor who opened the app in a tunnel
 * gets their menu entry back when the next screen loads, instead of having to
 * sign out to recover it.
 *
 * None of this is access control. It decides whether a menu entry is drawn. The
 * server decides everything else, on every request, every time.
 * ===========================================================================*/

/** 'unknown' means nobody has been able to ask yet, so the entry stays hidden. */
export type CouncillorAccess = 'unknown' | 'granted' | 'refused';

/** The fallback for a 403 that arrived without a sentence of its own. The
 *  server's own wording is preferred everywhere; this is only for a refusal that
 *  came through as a bare status.
 *
 *  DELIBERATELY VAGUE, and it did not use to be: it said "ask the governance
 *  team to add you to the elected members register", which is untrue for three
 *  of the four ways a seat stops working (the term has not started, the term has
 *  ended, the seat was marked not serving — all of them already ON the
 *  register). The server now names which one it is, so the only job left for
 *  this string is to be honest when there is no sentence to show, and guessing
 *  the reason is exactly what made the old one wrong. */
const TERM_SENTENCE =
  'Your papers are not being shown at the moment. Ask the governance team to check your seat on the elected '
  + 'members register, including the term dates and the sign-in it is linked to.';

let verdict: CouncillorAccess = 'unknown';
/** The session token the verdict was obtained with. */
let verdictToken: string | null = null;
let asking = false;
/**
 * What `account.isCouncillor` said when the current verdict was settled.
 *
 * A refusal is final for a token, which is right for an ordinary resident: the
 * app must not re-ask on every screen, and the answer cannot change under them.
 * But the flag CAN change under them — a governance officer links the seat to
 * their customer record while they have the app open — and the unflagged branch
 * below settles 'refused' WITHOUT asking the server at all. Without this, the
 * early return then kept that refusal for the rest of the session and the
 * councillor had to sign out and in to see a section they had just been given.
 * So a verdict settled while unflagged is re-opened the moment the flag turns
 * true, and nothing else is.
 */
let verdictFlag: boolean | null = null;
/**
 * The server's own sentence when it refused, kept ONLY so the drawer can say
 * something true where the entry used to be.
 *
 * WHY THIS EXISTS. A term ends on a date. The morning after, an account that has
 * had "My Meetings" in its menu for four years signs in and the probe below gets
 * a 403 — and until this, the entry simply was not drawn. Nothing anywhere said
 * why. A former councillor met their own app having quietly lost a section, which
 * looks exactly like the app being broken, and the one thing they could not do
 * was find out which it was. That is the same defect as a meeting missing from
 * the list: an absence that answers two different questions the same way.
 *
 * It is a SENTENCE, not a verdict, and it changes no gate. The entry is still
 * only drawn on 'granted'.
 */
let refusal: string | null = null;

type Listener = () => void;
const listeners = new Set<Listener>();
function emit() {
  listeners.forEach((fn) => {
    try { fn(); } catch { /* one bad subscriber must not stop the rest */ }
  });
}

function settle(token: string | null, next: CouncillorAccess, why?: string | null, flagged?: boolean) {
  verdictToken = token;
  verdict = next;
  verdictFlag = flagged ?? null;
  // Only a refusal carries a sentence, and settling any other way clears the
  // last one — so a councillor who is added to the register mid-session and
  // reloads is not left reading why they used to be refused.
  refusal = next === 'refused' ? (why ?? null) : null;
  emit();
}

function verdictFor(token: string | null): CouncillorAccess {
  return token && verdictToken === token ? verdict : 'unknown';
}

async function askTheServer(token: string, flagged: boolean) {
  // Already answered for this session, or a question is already in the air.
  // The one exception is a verdict settled WITHOUT asking because the account
  // was not flagged: that is not the server's answer, so it is re-opened the
  // moment the flag turns true (see verdictFlag). A verdict the server gave is
  // final for the token either way.
  const settledUnflagged = verdictToken === token && verdictFlag === false && flagged;
  if (verdictToken === token && (verdict !== 'unknown' || asking) && !settledUnflagged) return;
  if (asking) return;
  if (!flagged) {
    // No call worth making: `require` tests customer.is_councillor before it
    // looks at anything else, so the answer is already known. No sentence
    // either: an ordinary resident is not owed an explanation for a section that
    // was never theirs, and offering one would tell them it exists.
    settle(token, 'refused', null, false);
    return;
  }
  asking = true;
  verdictToken = token;
  try {
    await portal.councillorMeetings();
    settle(token, 'granted', null, true);
  } catch (e) {
    // A refusal is final for this session. Anything else (no signal, the server
    // still starting up, a 500) is not an answer at all, so leave the verdict
    // unknown and let the next screen try again.
    const refused = e instanceof ApiError && e.status === 403;
    settle(token, refused ? 'refused' : 'unknown', refused ? (serverSentence(e) || TERM_SENTENCE) : null, true);
  } finally {
    asking = false;
  }
}

/**
 * Whether to offer this account the governance screens. Safe to call from
 * anywhere signed in: the probe happens at most once per session.
 */
export function useCouncillorAccess(): CouncillorAccess {
  const { token, isCouncillor } = useAuth();
  const [state, setState] = useState<CouncillorAccess>(() => verdictFor(token));

  useEffect(() => {
    const sync = () => setState(verdictFor(token));
    listeners.add(sync);
    sync();
    return () => { listeners.delete(sync); };
  }, [token]);

  useEffect(() => { if (token) askTheServer(token, isCouncillor); }, [token, isCouncillor]);

  return state;
}

/**
 * The sentence to show where the governance entry would have been, or null when
 * there is nothing to explain.
 *
 * It is non-null in exactly one situation: the customer record still says
 * councillor, and the SERVER refused — a term that has ended or has not started
 * yet, or a register row made inactive. That is the case the drawer used to
 * handle by drawing nothing, which left a former councillor looking at an app
 * that had lost a section overnight with no way to find out whether it was them
 * or the app.
 *
 * An ordinary resident always gets null, because their refusal is settled without
 * a sentence (see askTheServer) — they are not told about a section that was
 * never theirs. So is anyone whose probe has not answered yet: 'unknown' is not a
 * refusal, and explaining a tunnel as a lost seat would be worse than silence.
 */
export function useCouncillorRefusal(): string | null {
  const { token } = useAuth();
  const [state, setState] = useState<string | null>(() => (verdictFor(token) === 'refused' ? refusal : null));
  useEffect(() => {
    const sync = () => setState(verdictFor(token) === 'refused' ? refusal : null);
    listeners.add(sync);
    sync();
    return () => { listeners.delete(sync); };
  }, [token]);
  return state;
}

/** What went wrong, in the three shapes these screens actually have to explain.
 *  `message` is always a full sentence that says what to do next, because it is
 *  the only thing the councillor will read. */
export type CouncillorProblem = {
  kind: 'not-entitled' | 'not-yet' | 'failed';
  message: string;
};

function serverSentence(e: unknown): string | null {
  const msg = e instanceof Error ? e.message : '';
  return msg && msg.trim() ? msg.trim() : null;
}

/**
 * Turn a failed governance call into something a councillor can read, and,
 * where the server has refused them, take the menu entry away at the same time.
 *
 * The two are one function on purpose. A term ending is the one case where the
 * screen has learnt something the menu has not, and splitting it in two meant
 * five screens each having to remember to say so; the one that forgot would have
 * left an entry in the drawer leading to a screen that only ever explains itself.
 */
export function noteCouncillorProblem(e: unknown): CouncillorProblem {
  const status = e instanceof ApiError ? e.status : -1;
  if (status === 403) {
    const message = serverSentence(e) || TERM_SENTENCE;
    // The sentence goes to the drawer as well as to the screen. Without it the
    // entry vanishes on the next render and the explanation goes with it the
    // moment the councillor navigates away from the screen that got the 403.
    settle(verdictToken, 'refused', message);
    return { kind: 'not-entitled', message };
  }
  if (status === 404) {
    // The pack before its agenda is published, or a meeting that has gone. The
    // server's own wording explains which, and it is already a full sentence.
    return { kind: 'not-yet', message: serverSentence(e) || 'That meeting could not be found.' };
  }
  // Including status 0, which api/client.ts has already worded for a resident
  // who is offline or whose council server is still starting up.
  return { kind: 'failed', message: serverSentence(e) || 'Something went wrong. Try again in a moment.' };
}
