import { useEffect, useRef, useState } from 'react';
import { fetchEnvironment, type EnvironmentAnswer } from './api';
import './styles/screens/batch3.css';

/* =============================================================================
 * EnvironmentChip, the permanent, positive statement of which system this is.
 *
 * NOT `StatusChip` from ui.ts, and it must not become it. The shared chip is
 * coloured from a MEANING out of a six-tone palette; this one has to be
 * distinguishable at EVERY council, so its abnormal state is a documented
 * literal (#a4004b, see lg-env-chip--abnormal in batch3.css) precisely BECAUSE it must not be
 * derived from the one colour that differs at every council, and its calm state
 * is translucent white-on-brand furniture rather than a status fill. The five
 * declarations in this file named "chip" are all this one signal. See the note
 * above CHIP_BUDGET in db/staffnavtest.js.
 *
 * =============================================================================
 * WHY A CHIP AS WELL AS THE BAND
 * =============================================================================
 * EnvironmentBanner.tsx puts a pink band across every screen of a NON-production
 * install and draws NOTHING at all in production. That asymmetry is right for
 * safety (an install nobody has labelled is assumed to be the real one), but it
 * leaves production with no signal of its own, and the absence of a band is not
 * a statement. It is indistinguishable from:
 *
 *   * a band that failed to render, or that a stylesheet is covering;
 *   * a web server started from a stale or half-written local-config.ps1;
 *   * an install where LGERP_ENVIRONMENT was never set at all, which is the
 *     common case, because only Setup-Test.bat ever writes it. A council that
 *     ran Setup.bat twice has two windows open and no band in either.
 *
 * "I still cannot tell if I am in the test or production environment clearly"
 * is the report, and it is correct. A POSITIVE statement can be seen to be
 * missing. An absence cannot. So this chip names the environment in BOTH
 * directions and never goes away.
 *
 * =============================================================================
 * QUIET FOR PRODUCTION, LOUD FOR EVERYTHING ELSE
 * =============================================================================
 * The band keeps its job exactly as it is: full width, undismissable,
 * role="alert", aria-live="assertive", #a4004b. Nothing here softens it and
 * nothing here replaces it.
 *
 * THE CHOICE THIS FILE MAKES, stated because the brief asked for it: in a
 * non-production environment the chip DOES still render, as a CALM RESTATEMENT
 * in the same quiet furniture styling it uses in production, naming the
 * environment ("Test environment"). It is not a second loud thing beside the
 * band, and it is not styled like a warning.
 *
 * It renders rather than disappearing for two reasons:
 *
 *   1. One place, one habit. The value of a permanent fixture is that a person
 *      learns where to look. A chip that vanished in some environments would
 *      teach two rules instead of one, and the rule it would teach second is
 *      the one about absences that this component exists to delete.
 *   2. Two independent statements. The band and the chip are drawn by different
 *      components, in different parts of the document, from different state. A
 *      band hidden by a stacking-context bug, an overlay or a print stylesheet
 *      leaves the chip saying "Test environment" in the header regardless.
 *
 * =============================================================================
 * THE COLOUR, AND THE ONE DOCUMENTED EXCEPTION
 * =============================================================================
 * The ORDINARY states (production, non-production, still checking) are drawn in
 * ordinary furniture: a translucent white overlay on the sidebar's own brand
 * fill, exactly like the account button beside it. That is deliberate. The chip
 * is not a warning in those states, it is a label, and a label that shouts is a
 * label people stop reading.
 *
 * The ABNORMAL states are the exception, and they follow the precedent
 * EnvironmentBanner.tsx sets and for the same reason. `var(--lg-brand)` is the
 * COUNCIL'S OWN colour: different at every council and potentially anything,
 * including a tone indistinguishable from whatever we picked. A signal that has
 * to be seen therefore cannot be derived from it. #a4004b with white text
 * measures 7.8:1 and looks like nothing else in the product at any council, so
 * the two abnormal states use it as a literal:
 *
 *   * ENVIRONMENT UNKNOWN. The API could not be reached, so this build does
 *     not know what it is. It must NOT default to "Production": a confident
 *     wrong answer here is worse than the silence it replaces.
 *   * ENVIRONMENT MISMATCH. The server and the database disagree about which
 *     environment they belong to (environment.service.ts describe() →
 *     databaseStampMismatch). This is the case the band CANNOT cover: when the
 *     server is configured as production and the database is stamped test, the
 *     band draws nothing at all, because isProduction is true. Outbound is
 *     blocked, somebody has pointed a server at the wrong database, and until
 *     now no staff screen said so. The chip must not quietly say "Production"
 *     in that state, so it says the thing that is actually true.
 *
 * =============================================================================
 * ACCESSIBILITY (WCAG 2.2 AA)
 * =============================================================================
 *   * THE WORDS CARRY THE MEANING, not the colour (1.4.1). Every state is a
 *     full phrase: "Production environment", "Test environment", "Environment
 *     unknown". Removing all colour from this chip loses nothing.
 *   * NOT AN ALERT in the ordinary states. role="alert" / aria-live="assertive"
 *     interrupts whatever a screen-reader user is doing, and a calm chip that
 *     interrupts on every single page load is worse than no chip at all. This
 *     is role="status" with aria-live="polite": nothing is announced on the
 *     first paint, and the move from "Checking…" to the answer is spoken at the
 *     next natural pause. The band keeps assertive, because the band is the
 *     alarm.
 *   * NOT INTERACTIVE, so it is not in the tab order: no tabIndex, no button,
 *     no popover, no title-attribute tooltip holding information that is not
 *     also on screen. There is nothing to dismiss and nothing to open.
 *   * The accessible name is the visible text (2.5.3 Label in Name). The chip's
 *     own dot is decorative and aria-hidden.
 * ===========================================================================*/

/** The five things the chip can be. `checking` is the honest starting state,
 *  and the two abnormal ones are the reason there are five rather than two. */
export type ChipState = 'checking' | 'production' | 'nonproduction' | 'unknown' | 'mismatch';

export type Chip = {
  state: ChipState;
  /** The whole message, in words. Nothing is carried by colour alone. */
  text: string;
  /** The longer sentence, for the places with room for it (the sign-in card). */
  detail: string;
  /** True for the two states that need the non-brand colour. See the header. */
  abnormal: boolean;
};

/**
 * What the static web server put on the page before any JavaScript ran, read
 * exactly as EnvironmentBanner.tsx reads it. It is available at the FIRST paint,
 * which the API answer is not.
 *
 * It can only ever say "not production": the config carries a name only when
 * one was configured, and an unset name is the case we must not guess from (see
 * the header). So a missing value leaves the chip in `checking` rather than
 * promoting it to "Production", and the API is what confirms production.
 */
function fromRuntimeConfig(): string | null {
  try {
    const cfg = (window as any).__LGERP__ as { environment?: string; environmentLabel?: string } | undefined;
    const name = String(cfg?.environment ?? '').trim().toLowerCase();
    if (!name || name === 'production') return null;
    return cfg?.environmentLabel || (name.charAt(0).toUpperCase() + name.slice(1));
  } catch { return null; }
}

/** Turn an API answer (or the lack of one) into the chip's whole content. */
export function chipFor(answer: EnvironmentAnswer | null | undefined, early: string | null = null): Chip {
  if (answer && answer.databaseStampMismatch) {
    return {
      state: 'mismatch',
      text: 'Environment mismatch',
      detail: answer.mismatchWarning
        || 'This server and the database it is connected to disagree about which environment they are. Nothing is being sent.',
      abnormal: true,
    };
  }
  if (answer && answer.isProduction) {
    return {
      state: 'production',
      text: 'Production environment',
      detail: 'This is the council\'s real system. Emails, text messages, alerts and payments are sent normally.',
      abnormal: false,
    };
  }
  if (answer) {
    const label = answer.environmentLabel || 'Non-production';
    return {
      state: 'nonproduction',
      text: `${label} environment`,
      detail: 'Data here is a copy, and nothing sent from it reaches a resident.',
      abnormal: false,
    };
  }
  if (early) {
    // The static server said this install is not production. That is enough to
    // name it on the first frame, and the API answer replaces it a moment later.
    return {
      state: 'nonproduction',
      text: `${early} environment`,
      detail: 'Data here is a copy, and nothing sent from it reaches a resident.',
      abnormal: false,
    };
  }
  return {
    state: 'checking',
    text: 'Checking environment…',
    detail: 'Asking the server which environment this is.',
    abnormal: false,
  };
}

/** The state the chip lands in when the server never answers. Separate from
 *  `checking` on purpose: "I have not asked yet" and "I asked and could not
 *  find out" are different facts, and only the second is worth marking.
 *  Exported so db/environmenttest.js can render this case as well as the other
 *  four, rather than asserting it from the source. */
export const UNKNOWN_CHIP: Chip = {
  state: 'unknown',
  text: 'Environment unknown',
  detail: 'The server could not be reached, so this window cannot say whether it is the real system or a copy. '
    + 'Check the API is running before doing anything you would not want to do in the wrong one.',
  abnormal: true,
};

/** How long to wait before asking again while the answer is still unknown. The
 *  website is served by a different process from the API and is frequently ready
 *  first, so "not answering yet" is a normal state for a few seconds after
 *  Start.bat, and the chip has to resolve itself when the server arrives. */
const RETRY_MS = 8000;

/**
 * The chip's data. Exported so the sign-in card and the sidebar share one answer
 * and cannot drift apart, and so the test suite can drive it directly.
 */
export function useEnvironmentChip(): Chip {
  const early = useRef<string | null>(null);
  if (early.current === null) early.current = fromRuntimeConfig();
  const [chip, setChip] = useState<Chip>(() => chipFor(null, early.current));

  useEffect(() => {
    let live = true;
    let timer: any = null;
    let attempts = 0;
    const askOnce = async () => {
      const answer = await fetchEnvironment();
      if (!live) return;
      if (answer) { setChip(chipFor(answer, early.current)); return; }
      // No answer. Say so rather than falling back to the early value: the
      // static server's copy of the setting is the one that goes stale, and a
      // chip repeating it while the API is unreachable would be reporting the
      // configuration of the wrong process.
      attempts += 1;
      // The first miss is usually just a cold start, so it stays on "Checking…"
      // for one retry rather than raising an alarm the console is about to
      // clear. After that it is a fact, and the chip states it.
      if (attempts > 1) setChip(UNKNOWN_CHIP);
      timer = setTimeout(askOnce, RETRY_MS);
    };
    void askOnce();
    return () => { live = false; if (timer) clearTimeout(timer); };
  }, []);

  return chip;
}

/* ---- The colours ----------------------------------------------------------
 * The chip is drawn on the sidebar header and on the sign-in card's brand
 * panel, both of which are painted in the COUNCIL'S own colour. So the ordinary
 * scheme is a translucent white overlay, which is the same device the account
 * button beside it uses: the chip sits in the furniture and follows whatever
 * colour the council chose, without anything here knowing what that is.
 *
 * The abnormal scheme is the documented exception in the file header: a literal
 * #a4004b with white text (7.8:1), for the same reason EnvironmentBanner.tsx
 * uses one. A signal that has to be distinguishable at EVERY council cannot be
 * derived from the one value that is different at every council. */

/* The chip's look is the lg-env-chip classes in batch3.css (10 November: no
   inline styles): lg-env-chip--normal is the translucent overlay that ends in
   an ellipsis, lg-env-chip--abnormal the fixed magenta. */
function chipClass(chip: Chip): string {
  return `lg-env-chip ${chip.abnormal ? 'lg-env-chip--abnormal' : 'lg-env-chip--normal'}`;
}

/**
 * The chip itself.
 *
 * Rendered inside the sidebar header (App.tsx) and on the sign-in card
 * (Login.tsx), which are the two places a staff member is looking when the
 * question "which system is this?" matters: all day, and at the moment of
 * choosing between two windows.
 *
 * The explanatory sentence is drawn for the ABNORMAL states only. In the
 * ordinary ones the two words are the whole message and a paragraph under them
 * would be furniture nobody reads. In the two abnormal ones this is frequently
 * the only place the problem is stated at all: a production-configured server
 * on a test-stamped database raises no band, because `isProduction` is true.
 */
export function EnvironmentChip({ className }: { className?: string } = {}) {
  return <ChipView chip={useEnvironmentChip()} className={className} />;
}

/**
 * The chip's markup, given a state. Split out from the component above, and
 * exported, for ONE reason: it is the half that can be rendered to static markup
 * in node (react-dom/server does not run effects), so db/environmenttest.js can
 * inspect the DOM this actually produces in each case rather than reading the
 * source and hoping. `EnvironmentChip` is `useEnvironmentChip()` plus this and
 * nothing else, so there is no third thing that could behave differently.
 */
export function ChipView({ chip, className }: { chip: Chip; className?: string }) {
  return (
    <div
      /* A status, not an alert. See the header: an assertive announcement on
         every page load is worse than nothing, and the band is the alarm. */
      role="status"
      aria-live="polite"
      data-lg-environment-chip={chip.state}
      className={`lg-flex lg-col lg-items-start lg-gap-1 lg-env-chip__wrap${className ? ' ' + className : ''}`}
    >
      {/* `title` because the chip truncates: the normal chip ends in an ellipsis, and
          the chip's own words are the only thing that says which environment
          this is. The band above it is the alarm, this is the label. */}
      <span title={chip.text} className={chipClass(chip)}>
        {/* Decoration. The words beside it already say everything (1.4.1). */}
        <span aria-hidden="true" className={`lg-shrink-0 lg-environment-chip__chip-view-text ${chip.abnormal ? 'lg-env-chip__dot--abnormal' : 'lg-env-chip__dot--normal'}`} />
        {chip.text}
      </span>
      {chip.abnormal && (
        <span className="lg-text-white lg-fs-xs lg-fw-500 lg-environment-chip__chip-view-text-2">{chip.detail}</span>
      )}
    </div>
  );
}
