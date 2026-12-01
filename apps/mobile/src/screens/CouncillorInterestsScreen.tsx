import React, { useCallback, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '../components/icons';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, shadow, spacing, type, makeStyles, fs } from '../theme';
import { Banner, EmptyState, Loading } from '../components/ui';
import { Tag, WithheldLine } from '../components/governance';
import { Screen } from '../components/Screen';
import { portal } from '../api/portal';
import { noteCouncillorProblem, type CouncillorProblem } from '../auth/councillorAccess';
import { prettyStatus, shortDate } from '../util/format';
import type { CouncillorInterest, InterestAction, InterestKind } from '../api/types';
import type { AppScreenProps } from '../navigation/types';

/**
 * The declarations this councillor has made.
 *
 * Read-only, and honestly so: a declaration is made in the chamber and recorded
 * by the governance team, and there is no endpoint to lodge or amend one from
 * the app. A form here would be a form that quietly disagrees with the minutes.
 * The screen says where to go instead, because a record you cannot correct and
 * are not told how to correct is worse than no record.
 *
 * Like the voting record, this is a public-office record on the councillor's own
 * screen: the endpoint takes no parameter and scopes itself to the councillor
 * row behind the session, so there is nothing here that could ask for a
 * colleague's declarations.
 *
 * ---- THE DECLARATION IS THEIRS; THE ITEM'S NAME IS THE COUNCIL'S ---------
 *
 * Being scoped to the councillor's own row was mistaken for being safe. The
 * declaration IS theirs and stays whole — when, what kind, the nature they gave,
 * what they did about it — but what the item they declared against was CALLED is
 * the council's closed business, and on a tender item it is exactly what the
 * closure ground exists to protect. It is withheld unless they may read that
 * meeting's closed session today. The long note on `myInterests` in
 * apps/api/src/governance/councillor.service.ts sets out why this is not relaxed
 * for somebody who plainly knew the item at the time; do not "restore" it here.
 *
 * THREE ENDINGS FOR ONE LINE, AND THEY MUST NOT LOOK ALIKE. A declaration made
 * for the whole meeting has no item to name; a declaration on an item whose title
 * is withheld has one and is not being shown it; and an ordinary declaration has
 * both. All three used to collapse into the same `[itemNo, itemTitle].join('. ')
 * || 'Declared for the whole meeting'`, which on a withheld record printed either
 * a bare item number or, worse, told a councillor their item-specific declaration
 * had been made for the whole meeting. `confidentialWithheld` is what tells them
 * apart.
 */

/** The three kinds the database allows, in the words the Code of Conduct uses. */
const KINDS: Partial<Record<InterestKind, string>> = {
  pecuniary: 'Pecuniary interest',
  non_pecuniary_significant: 'Non-pecuniary interest, significant',
  non_pecuniary_less_significant: 'Non-pecuniary interest, less than significant',
};

/** What the councillor did about it. Recorded as three values, and each one is a
 *  different thing to have done, so none of them is paraphrased into another. */
const ACTIONS: Partial<Record<InterestAction, string>> = {
  left_chamber: 'Left the chamber',
  did_not_vote: 'Stayed, did not vote',
  remained: 'Remained and took part',
};

export function CouncillorInterestsScreen(_props: AppScreenProps<'CouncillorInterests'>) {
  const styles = useStyles();
  const [interests, setInterests] = useState<CouncillorInterest[] | null>(null);
  const [problem, setProblem] = useState<CouncillorProblem | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try {
      setProblem(null);
      setInterests(await portal.councillorInterests());
    } catch (e) {
      setProblem(noteCouncillorProblem(e));
      setInterests([]);
    }
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const onRefresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };

  const refused = problem?.kind === 'not-entitled';

  return (
    <Screen title="My Declared Interests" refreshing={refreshing} onRefresh={onRefresh}>
      <Banner kind="error">{problem?.kind === 'failed' ? problem.message : null}</Banner>

      {refused ? (
        <EmptyState
          icon={<Ionicons name="lock-closed-outline" size={44} color={colors.brandLight} />}
          title="This area is for serving councillors"
          body={problem?.message}
        />
      ) : interests === null ? (
        <Loading label="Loading your declarations…" />
      ) : interests.length === 0 ? (
        <EmptyState
          icon={<Ionicons name="hand-left-outline" size={44} color={colors.brandLight} />}
          title="Nothing declared yet"
          body="A declaration you make at a meeting is recorded by the governance team and appears here. If you have made one and cannot see it, ask them to check the register."
        />
      ) : (
        interests.map((d) => {
          // The three endings, kept apart. A withheld record always has an item
          // behind it (the server withholds nothing on a whole-of-meeting
          // declaration), so it never falls through to the whole-meeting wording.
          const itemPart = d.itemTitle
            ? [d.itemNo, d.itemTitle].filter(Boolean).join('. ')
            : d.confidentialWithheld
              ? `Item ${d.itemNo || 'number not recorded'}`
              : d.itemNo
                ? `Item ${d.itemNo}`
                : 'Declared for the whole meeting';
          return (
            <View key={d.id} style={styles.card}>
              <Text style={styles.kind}>{KINDS[d.interestKind] || prettyStatus(d.interestKind)}</Text>
              <Text style={styles.nature}>{d.nature}</Text>

              <View style={styles.chips}>
                <Tag text={ACTIONS[d.actionTaken] || prettyStatus(d.actionTaken)} />
              </View>

              <View style={styles.divider} />
              <Text style={styles.meeting}>{d.meetingTitle}</Text>
              <Text
                style={styles.meta}
                accessibilityLabel={d.confidentialWithheld
                  ? `${shortDate(d.meetingDate)}. ${itemPart}. Title not shown.`
                  : undefined}
              >
                {[shortDate(d.meetingDate), itemPart].filter(Boolean).join(' · ')}
              </Text>
              {/* Where the item's title would have been. */}
              <WithheldLine reason={d.confidentialWithheld ? d.confidentialWithheldReason : null} />
            </View>
          );
        })
      )}

      {!refused && interests !== null && (
        <Text style={styles.footNote}>
          This is the register the governance team keeps for you. Declarations are made at the meeting and
          recorded from the minutes, so they cannot be added or changed here. If something is missing or
          wrong, tell the governance team.
        </Text>
      )}
    </Screen>
  );
}

const useStyles = makeStyles(() => ({
  card: { backgroundColor: colors.card, borderRadius: radius.md, padding: spacing(4), marginBottom: spacing(3), ...shadow.card },
  kind: { ...type.label, color: colors.brand, textTransform: 'uppercase', letterSpacing: 0.4 },
  nature: { color: colors.text, fontSize: fs(14.5), lineHeight: 21, marginTop: spacing(2) },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: spacing(3) },
  divider: { height: 1, backgroundColor: colors.line, marginVertical: spacing(3) },
  meeting: { fontSize: fs(14), fontWeight: '600', color: colors.text },
  meta: { color: colors.textDim, fontSize: fs(12.5), marginTop: 2 },
  footNote: { color: colors.textDim, fontSize: fs(12.5), lineHeight: 18 },
}));
