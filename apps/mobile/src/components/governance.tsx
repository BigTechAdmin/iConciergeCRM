import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Ionicons } from './icons';
import { colors, radius, spacing, type, makeStyles, fs } from '../theme';

/**
 * The marks the governance screens share.
 *
 * WHY THE WORD IS FIXED HERE. A councillor reads the same papers in two places:
 * the staff workspace (apps/web/src/GovernanceChrome.tsx, ConfidentialChip) and
 * this app. Those two calling the same item "Confidential" and "Restricted"
 * would be a governance failure dressed as a wording choice, so the vocabulary
 * is copied deliberately: **Confidential**, and **closed session** for the part
 * of the meeting it belongs to. The staff chip carries the closure ground beside
 * the word; so does this one.
 */

/** Marks one item, resolution or report as closed-session business. */
export function ConfidentialChip({ ground }: { ground?: string | null }) {
  const styles = useStyles();
  return (
    <View style={styles.chip}>
      <Ionicons name="lock-closed" size={12} color={colors.danger} />
      {/* The accessible name says what the mark MEANS, not just the word. A
          screen-reader user gets "Confidential" and nothing else from the chip
          alone, and the whole point of marking the item is that they know before
          they read it. */}
      <Text
        style={styles.chipText}
        accessibilityLabel={`Confidential, closed session${ground ? `, ground ${ground}` : ''}`}
      >
        Confidential{ground ? ` · ${ground}` : ''}
      </Text>
    </View>
  );
}

/** A neutral chip for the smaller facts on an item (a late item, a vote). */
export function Tag({ text, fg, bg }: { text: string; fg?: string; bg?: string }) {
  const styles = useStyles();
  return (
    <View style={[styles.chip, { backgroundColor: bg || colors.line }]}>
      <Text style={[styles.chipText, { color: fg || colors.text }]}>{text}</Text>
    </View>
  );
}

/** A label-above-value fact, used on the meeting and request cards. */
export function Fact({ label, value }: { label: string; value?: string | null }) {
  const styles = useStyles();
  if (!value) return null;
  return (
    <View style={styles.fact}>
      <Text style={styles.factLabel}>{label}</Text>
      <Text style={styles.factValue}>{value}</Text>
    </View>
  );
}

/**
 * The standing notice at the top of a pack that has closed-session business in
 * it, and the reason there is no Share button anywhere on that screen.
 *
 * Said in words rather than left to the red chips. A councillor is accountable
 * for what they do with these papers, and "do not forward it" is not something
 * a colour can tell them.
 */
export function ClosedSessionNotice({ count }: { count: number }) {
  const styles = useStyles();
  return (
    <View style={styles.notice}>
      <View style={styles.noticeHead}>
        <Ionicons name="lock-closed" size={16} color={colors.danger} />
        <Text style={styles.noticeTitle}>
          {count === 1 ? 'One item here is confidential' : `${count} items here are confidential`}
        </Text>
      </View>
      <Text style={styles.noticeBody}>
        They are closed-session business: they are not in the public business paper, not in the public
        minutes, and not in the decisions register. They stay in this app. There is nothing here that
        sends, prints or saves them, so please do not photograph or re-type them either.
      </Text>
    </View>
  );
}

/**
 * The notice a councillor reads in place of confidential business, when they are
 * not a member of the committee whose meeting it is.
 *
 * ---- IT IS NOT AN ERROR, AND IT IS NOT A DEAD END -------------------------
 *
 * A councillor who is not on the Works and Infrastructure Committee may still
 * read that committee's PUBLIC agenda, and the product's ruling is that they see
 * the meeting listed, see that agenda, and are told in a sentence why the rest is
 * not there. A refusal screen, or an agenda that silently comes up empty, is that
 * ruling not implemented no matter what the server returned. So this is a panel
 * in the body of the screen, in the brand's own quiet tint rather than the danger
 * red the confidential marks use: the closed session is not a fault, and the
 * councillor has done nothing wrong.
 *
 * ---- THE SENTENCE IS THE SERVER'S ----------------------------------------
 *
 * `reason` is rendered exactly as it arrives. The API composes it — naming the
 * committee, and saying who to ask if they believe they should be a member —
 * precisely so that there is ONE wording, decided once. A sentence written here
 * as well would be a second decision about what a councillor is told, taken in
 * the place least likely to be revisited.
 *
 * ---- WHY THE COUNT IS SAID OUT LOUD --------------------------------------
 *
 * An agenda that runs 8.1, 8.3, 8.4 with nothing in between reads as a bug, and
 * a councillor who reads it as a bug rings the governance team about the wrong
 * thing. The count is the WHOLE of what is said: no title, no author, no length,
 * no greyed-out row, nothing that could be reassembled into the business itself.
 *
 * ---- WHY THE CONTAINER IS ALWAYS RENDERED --------------------------------
 *
 * The same reason as <Banner> (components/ui.tsx): a live region is a promise
 * made in advance. This notice arrives when a fetch resolves, so a container
 * created at the same instant as its sentence is a container assistive technology
 * was never watching — and a blind councillor is then told nothing at all about
 * the half of the meeting that is missing. Mounted empty it draws nothing and
 * takes no height. Polite rather than assertive: it is the state of the screen
 * they have just opened, not an interruption.
 */
export function WithheldNotice({ reason, itemsWithheld }: { reason?: string | null; itemsWithheld?: number | null }) {
  const styles = useStyles();
  const empty = !reason;
  const n = Math.max(0, Number(itemsWithheld || 0));
  return (
    <View
      style={empty ? styles.noticeEmpty : styles.withheld}
      accessibilityLiveRegion="polite"
      role="status"
      aria-live="polite"
    >
      {empty ? null : (
        <>
          <View style={styles.noticeHead}>
            <Ionicons name="lock-closed-outline" size={16} color={colors.brand} />
            <Text style={styles.withheldTitle}>The confidential business is not shown</Text>
          </View>
          <Text style={styles.noticeBody}>{reason}</Text>
          {n > 0 && (
            <Text style={styles.withheldCount}>
              {n === 1 ? '1 confidential item is not shown' : `${n} confidential items are not shown`}, so the numbering on
              the agenda below skips {n === 1 ? 'it' : 'them'}. The count is the only thing this app holds about{' '}
              {n === 1 ? 'it' : 'them'}.
            </Text>
          )}
        </>
      )}
    </View>
  );
}

/**
 * The same notice, for ONE RECORD inside a list, rather than for a whole screen.
 *
 * ---- WHY THIS EXISTS AT ALL ----------------------------------------------
 *
 * Three councillor routes — the voting history, the interest declarations and
 * the request outcomes — were written before committee membership existed and
 * asked "is this row about me" where they should have asked "may I read this
 * closed session". They now withhold in SQL, so the confidential string never
 * leaves the database, and each withheld record arrives carrying
 * `confidentialWithheld` and a composed `confidentialWithheldReason`.
 *
 * What the app did with that was nothing, and nothing is the failure this
 * component fixes. A withheld resolution degraded to a row with a resolution
 * number on it and NOT ONE WORD about why the rest was absent: no leak, and
 * nothing a councillor could read as anything but a broken product. A record
 * they cannot see is a fact about the council's business; a blank field is a
 * fact about the software, and a councillor cannot tell the two apart.
 *
 * ---- IT FOLLOWS WithheldNotice, DELIBERATELY -----------------------------
 *
 * Same brand tint rather than the danger red the confidential marks use, same
 * lock-closed-outline, same always-mounted polite live region, and above all the
 * same rule about the sentence: `reason` is rendered EXACTLY as it arrives from
 * apps/api/src/governance/councillor.service.ts (withheldReason), which composes
 * all three shapes of it — not a member of a named committee, the agenda is not
 * published yet, and the bare case — so that there is ONE wording for this in
 * the product. A sentence written here as well would be a second decision about
 * what a councillor is told, taken in five places instead of one.
 *
 * The lead is a LABEL, not a reason, for the same reason WithheldNotice has a
 * title: the tint and the padlock are a colour and a picture, and "something is
 * missing here on purpose" is not something either of them can say (WCAG 1.4.1).
 *
 * ---- WHAT IT MUST NEVER BE GIVEN -----------------------------------------
 *
 * Only the sentence. Not a length, not a first line, not a character count, not
 * a greyed-out title: the withheld string is not in the response at all, and
 * nothing here may reconstruct a trace of it. What stays visible beside this
 * notice is the CITATION the server kept on purpose — the reference, the
 * resolution number, the item number, the status, the due date — because that is
 * what lets a councillor ring the governance team about one particular record
 * rather than about "one of the things you are not showing me".
 */
export function WithheldLine({ reason }: { reason?: string | null }) {
  const styles = useStyles();
  const empty = !reason;
  return (
    <View
      style={empty ? styles.noticeEmpty : styles.withheldLine}
      accessibilityLiveRegion="polite"
      role="status"
      aria-live="polite"
    >
      {empty ? null : (
        <>
          <View style={styles.noticeHead}>
            <Ionicons name="lock-closed-outline" size={14} color={colors.brand} />
            <Text style={styles.withheldLineTitle}>Not shown to you</Text>
          </View>
          <Text style={styles.withheldLineBody}>{reason}</Text>
        </>
      )}
    </View>
  );
}

/**
 * A meeting that did not go ahead.
 *
 * Cancelled meetings are LISTED rather than dropped, and this is the other half
 * of that decision. A councillor has to be able to tell a cancellation from a
 * committee they are not a member of, and from an agenda that has not been
 * published: a meeting quietly missing from the list answers all three the same
 * way, and a cancelled meeting shown with no mark on it reads as a meeting they
 * are about to be late for.
 *
 * Amber rather than red: nothing has failed and nothing here is confidential.
 * The container is always rendered, for the reason set out on WithheldNotice.
 */
export function CancelledNotice({ cancelled, papers }: { cancelled?: boolean | null; papers?: boolean }) {
  const styles = useStyles();
  return (
    <View
      style={cancelled ? styles.cancelled : styles.noticeEmpty}
      accessibilityLiveRegion="polite"
      role="status"
      aria-live="polite"
    >
      {cancelled ? (
        <>
          <View style={styles.noticeHead}>
            <Ionicons name="close-circle-outline" size={16} color={colors.warn} />
            <Text style={styles.cancelledTitle}>This meeting was cancelled</Text>
          </View>
          <Text style={styles.noticeBody}>
            It did not go ahead, nothing listed for it was considered, and no resolution was made at it.
            {papers ? ' The papers stay here so you can see what had been listed.' : ''} Ask the governance team when the
            business will next be listed.
          </Text>
        </>
      ) : null}
    </View>
  );
}

const useStyles = makeStyles(() => ({
  chip: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    backgroundColor: colors.dangerBg, borderRadius: radius.pill,
    paddingHorizontal: 9, paddingVertical: 3, alignSelf: 'flex-start',
  },
  chipText: { fontSize: fs(11.5), fontWeight: '700', color: colors.danger, letterSpacing: 0.2 },
  fact: { minWidth: 110 },
  factLabel: { color: colors.textDim, fontSize: fs(10.5), fontWeight: '700', letterSpacing: 0.6, textTransform: 'uppercase' },
  factValue: { color: colors.text, fontSize: fs(13), marginTop: 2 },
  notice: {
    backgroundColor: colors.dangerBg, borderRadius: radius.sm, padding: spacing(3),
    borderLeftWidth: 3, borderLeftColor: colors.danger, marginBottom: spacing(3),
  },
  noticeHead: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 4 },
  noticeTitle: { ...type.label, color: colors.danger, flex: 1 },
  noticeBody: { color: colors.text, fontSize: fs(13), lineHeight: 19 },
  /* The same live region with nothing in it: in the document for assistive
     technology to have been watching, and drawing nothing at all. Exactly the
     shape components/ui.tsx uses for an empty Banner. */
  noticeEmpty: { height: 0, margin: 0, padding: 0 },
  withheld: {
    backgroundColor: colors.brandDim, borderRadius: radius.sm, padding: spacing(3),
    borderLeftWidth: 3, borderLeftColor: colors.brand, marginBottom: spacing(3),
  },
  withheldTitle: { ...type.label, color: colors.brand, flex: 1 },
  withheldCount: { color: colors.text, fontSize: fs(12.5), lineHeight: 18, marginTop: spacing(2), fontWeight: '600' },
  /* The in-card form: the same tint and the same left rule as the screen-level
     notice, one step quieter, because it sits among the facts of one record
     rather than framing a whole screen. */
  withheldLine: {
    backgroundColor: colors.brandDim, borderRadius: radius.sm, padding: spacing(2),
    borderLeftWidth: 3, borderLeftColor: colors.brand, marginTop: spacing(2),
  },
  withheldLineTitle: { ...type.label, color: colors.brand, flex: 1, fontSize: fs(11.5) },
  withheldLineBody: { color: colors.text, fontSize: fs(12.5), lineHeight: 18 },
  cancelled: {
    backgroundColor: colors.warnBg, borderRadius: radius.sm, padding: spacing(3),
    borderLeftWidth: 3, borderLeftColor: colors.warn, marginBottom: spacing(3),
  },
  cancelledTitle: { ...type.label, color: colors.warn, flex: 1 },
}));
