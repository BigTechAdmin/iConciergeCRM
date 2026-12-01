import React, { useCallback, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '../components/icons';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, shadow, spacing, type, makeStyles, fs } from '../theme';
import { Banner, EmptyState, Loading } from '../components/ui';
import { ConfidentialChip, Tag, WithheldLine } from '../components/governance';
import { Screen } from '../components/Screen';
import { portal } from '../api/portal';
import { noteCouncillorProblem, type CouncillorProblem } from '../auth/councillorAccess';
import { prettyStatus, shortDate } from '../util/format';
import type { CouncillorVote, CouncillorVoteValue } from '../api/types';
import type { AppScreenProps } from '../navigation/types';

/**
 * How this councillor voted.
 *
 * A voting record is a public-office record, not a private one: it is in the
 * minutes and in the decisions register the moment they are published. It is
 * still THIS councillor's screen, though, and there is nothing here that could
 * ask for somebody else's, because the endpoint takes no parameter and scopes
 * itself to the councillor row behind the session. Wanting to see how a
 * colleague voted is a reasonable thing to want and the public register is where
 * it belongs.
 *
 * A confidential resolution can appear here, which is why the mark is on the
 * card: the member voted on it, so it is theirs to see, and it is still closed
 * session.
 *
 * ---- "I VOTED ON IT" IS NOT "I MAY STILL READ IT" ------------------------
 *
 * That last sentence was doing too much work. Having voted on a resolution is a
 * fact about the past; whether the closed session may be read is a question about
 * NOW, and this route only ever asked the first. So it kept serving a
 * confidential resolution's body after a committee membership had been revoked,
 * and served it to a councillor recorded as `excluded` from the item — the person
 * who left the chamber, and precisely the person who must not learn what was
 * resolved in it.
 *
 * The API withholds it now, in SQL, and separately for the resolution and for the
 * item's title because the two can differ. `body`, `outcome` and `itemTitle`
 * therefore arrive null on a withheld record, and this screen's old
 * `{!!v.body && …}` showed a councillor a card with a number on it and no
 * explanation at all. What stands in their place is <WithheldLine>, carrying the
 * server's own sentence; the item NUMBER and the resolution number stay, because
 * a citation with no business in it is what lets a councillor check their own
 * record and ask about one particular row.
 *
 * ---- AND AN EXCLUSION IS NOT A VOTE THEY FAILED TO CAST ------------------
 *
 * `excluded` and `abstain` and `absent` are three different things to have done,
 * and the one a councillor is most likely to be asked about is the exclusion:
 * they declared an interest and were taken out of the count. The chip says the
 * word, and `exclusionNote` says what it means, in the server's wording, on the
 * card rather than behind a tap.
 */

/** The five values the database allows, said the way a councillor would say
 *  them. `absent` and `excluded` are different facts and are not merged:
 *  excluded means they had declared an interest and were not counted. */
const VOTES = (): Partial<Record<CouncillorVoteValue, { label: string; fg: string; bg: string }>> => ({
  for: { label: 'Voted for', fg: colors.success, bg: colors.successBg },
  against: { label: 'Voted against', fg: colors.danger, bg: colors.dangerBg },
  abstain: { label: 'Abstained', fg: colors.warn, bg: colors.warnBg },
  absent: { label: 'Absent', fg: colors.textDim, bg: colors.line },
  excluded: { label: 'Excluded, interest declared', fg: colors.warn, bg: colors.warnBg },
});

export function CouncillorVotingHistoryScreen(_props: AppScreenProps<'CouncillorVotingHistory'>) {
  const styles = useStyles();
  const [votes, setVotes] = useState<CouncillorVote[] | null>(null);
  const [problem, setProblem] = useState<CouncillorProblem | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try {
      setProblem(null);
      setVotes(await portal.councillorVotingHistory());
    } catch (e) {
      setProblem(noteCouncillorProblem(e));
      setVotes([]);
    }
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const onRefresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };

  const refused = problem?.kind === 'not-entitled';

  return (
    <Screen title="How I Voted" refreshing={refreshing} onRefresh={onRefresh}>
      <Banner kind="error">{problem?.kind === 'failed' ? problem.message : null}</Banner>

      {refused ? (
        <EmptyState
          icon={<Ionicons name="lock-closed-outline" size={44} color={colors.brandLight} />}
          title="This area is for serving councillors"
          body={problem?.message}
        />
      ) : votes === null ? (
        <Loading label="Loading your voting record…" />
      ) : votes.length === 0 ? (
        <EmptyState
          icon={<Ionicons name="checkbox-outline" size={44} color={colors.brandLight} />}
          title="No votes recorded yet"
          body="A vote appears here once the governance team has recorded the resolution it was cast on. Ask them if you expected to see one."
        />
      ) : (
        votes.map((v, i) => {
          const shown = VOTES()[v.vote] || { label: prettyStatus(v.vote), fg: colors.text, bg: colors.line };
          /* The number carries the line when the title is withheld, with the word
             "Item" in front of it so it reads as a citation rather than as a
             stray "10.1" where a title used to be. Worked out here rather than
             inline so the line a councillor SEES and the accessible name cannot
             drift apart. */
          const itemLine = v.itemTitle
            ? [v.itemNo, v.itemTitle].filter(Boolean).join('. ')
            : `Item ${v.itemNo || ''}`.trim();
          return (
            <View key={`${v.resolutionNo || 'r'}-${i}`} style={[styles.card, v.isConfidential && styles.cardConfidential]}>
              <Text style={styles.meeting}>{v.meetingTitle}</Text>
              <Text style={styles.when}>{shortDate(v.meetingDate)}</Text>

              {/* The accessible name says the title is absent, because that is
                  the distinction a screen-reader user decides on and neither the
                  tint below nor the padlock in it can say it. */}
              <Text
                style={styles.item}
                accessibilityLabel={v.itemTitle ? undefined : `${itemLine}. Title not shown.`}
              >
                {itemLine}
              </Text>

              <View style={styles.chips}>
                <Tag text={shown.label} fg={shown.fg} bg={shown.bg} />
                {v.isConfidential && <ConfidentialChip />}
                {!!v.outcome && <Tag text={`Resolution ${prettyStatus(v.outcome).toLowerCase()}`} />}
              </View>

              {/* Where the resolution's words would have been. One sentence
                  covers both halves: the server composes it to say whether it is
                  the resolution, the item's title, or the two together. */}
              <WithheldLine reason={v.confidentialWithheld ? v.confidentialWithheldReason : null} />
              {!!v.body && <Text style={styles.body}>{v.body}</Text>}
              {/* Why an `excluded` row is not a missing vote. It is their own act
                  on their own record, so it is served and shown whether or not
                  what was resolved is withheld — and it is a full sentence rather
                  than a colour, because "excluded" and "abstained" are drawn in
                  the same amber. */}
              {!!v.exclusionNote && <Text style={styles.exclusion}>{v.exclusionNote}</Text>}
              {/* The note is what the councillor asked to have recorded beside
                  their vote, so it is shown with it rather than hidden behind a
                  tap. */}
              {!!v.note && <Text style={styles.note}>Your note: {v.note}</Text>}
              <Text style={styles.ref}>
                {[v.resolutionNo ? `Resolution ${v.resolutionNo}` : null, shortDate(v.recordedAt)].filter(Boolean).join(' · ')}
              </Text>
            </View>
          );
        })
      )}

      {!refused && !!votes?.length && (
        <Text style={styles.footNote}>
          This is your own record. How the council as a whole voted is in the published minutes and in the
          council’s decisions register.
        </Text>
      )}
    </Screen>
  );
}

const useStyles = makeStyles(() => ({
  card: { backgroundColor: colors.card, borderRadius: radius.md, padding: spacing(4), marginBottom: spacing(3), ...shadow.card },
  cardConfidential: { borderLeftWidth: 3, borderLeftColor: colors.danger },
  meeting: { ...type.label, color: colors.brand },
  when: { color: colors.textDim, fontSize: fs(12.5), marginTop: 1 },
  item: { fontSize: fs(15), fontWeight: '600', color: colors.text, marginTop: spacing(2), lineHeight: 21 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: spacing(2) },
  body: { color: colors.text, fontSize: fs(13.5), lineHeight: 20, marginTop: spacing(3) },
  note: { color: colors.text, fontSize: fs(13), lineHeight: 19, marginTop: spacing(2), fontStyle: 'italic' },
  exclusion: { color: colors.text, fontSize: fs(13), lineHeight: 19, marginTop: spacing(3) },
  ref: { color: colors.textDim, fontSize: fs(12), marginTop: spacing(3) },
  footNote: { color: colors.textDim, fontSize: fs(12.5), lineHeight: 18 },
}));
