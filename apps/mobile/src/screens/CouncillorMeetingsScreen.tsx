import React, { useCallback, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '../components/icons';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, shadow, spacing, tint, makeStyles, fs } from '../theme';
import { Banner, EmptyState, Loading, StatusPill } from '../components/ui';
import { PillButton, PillRow } from '../components/inputs';
import { Tag } from '../components/governance';
import { Screen } from '../components/Screen';
import { portal } from '../api/portal';
import { noteCouncillorProblem, type CouncillorProblem } from '../auth/councillorAccess';
import { prettyStatus, shortDate } from '../util/format';
import type { CouncillorMeeting } from '../api/types';
import type { AppScreenProps } from '../navigation/types';

/**
 * An elected member's own meetings, and the way in to the rest of their
 * governance record.
 *
 * This is the landing screen of the councillor tier. The other three screens
 * (how they voted, what they have declared, what came of their requests) hang
 * off the pill row rather than off four separate drawer entries, because they
 * are one job: being a councillor. The drawer has one entry for the lot.
 *
 * Every screen under this one has to survive a 403 arriving mid-session, so none
 * of them assumes it got here legitimately. A term ends on a date, and the app
 * finds out when the server tells it.
 *
 * ---- WHAT THIS LIST HAS TO ANSWER, AND USED NOT TO ------------------------
 *
 * There was no committee anywhere on it. Every committee meeting read "Committee
 * Meeting", so a councillor who sits on two of the council's six had six
 * identical rows and no way to tell which two were theirs — and, until committee
 * membership existed at all, every one of those packs opened in full.
 *
 * Now each row says which BODY is meeting, and marks which of three things is
 * true: the pack opens in full, the pack is the public agenda only (a committee
 * they are not a member of), or the meeting was cancelled. Cancelled meetings are
 * in this list rather than filtered out of it, which is the whole point: a
 * councillor must never be left unable to tell a lapsed membership from a
 * cancellation from an agenda that has not been published, and a meeting that is
 * simply absent answers all three the same way.
 *
 * Which of the three comes off the row — `packScope`, `mayReadConfidential`,
 * `isCancelled` — and is never worked out here. The membership rule (the Mayor is
 * ex officio on every committee; the Deputy Mayor is not) lives in one SQL
 * function that the pack route calls too, so the list and the pack cannot
 * disagree. A copy of it in this file could.
 */
export function CouncillorMeetingsScreen({ navigation }: AppScreenProps<'CouncillorMeetings'>) {
  const styles = useStyles();
  const [meetings, setMeetings] = useState<CouncillorMeeting[] | null>(null);
  const [problem, setProblem] = useState<CouncillorProblem | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try {
      setProblem(null);
      setMeetings(await portal.councillorMeetings());
    } catch (e) {
      setProblem(noteCouncillorProblem(e));
      setMeetings([]);
    }
  }, []);
  // On focus rather than on mount: an agenda gets published while this screen
  // sits in the back stack, and coming back to a list that still says "not
  // published yet" is how a councillor misses a paper.
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const onRefresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };

  // A refusal is not an error. The server has told us this account is not a
  // serving member, which is a plain fact with a plain next step, so it gets the
  // empty-state treatment rather than a red banner.
  const refused = problem?.kind === 'not-entitled';

  return (
    <Screen title="My Meetings" refreshing={refreshing} onRefresh={onRefresh}>
      {!refused && (
        <PillRow style={styles.bottom2}>
          <PillButton title="How I voted" onPress={() => navigation.navigate('CouncillorVotingHistory')} />
          <PillButton title="My declared interests" onPress={() => navigation.navigate('CouncillorInterests')} />
          <PillButton title="What came of my requests" onPress={() => navigation.navigate('CouncillorRequestOutcomes')} />
        </PillRow>
      )}

      <Banner kind="error">{problem?.kind === 'failed' ? problem.message : null}</Banner>

      {refused ? (
        <EmptyState
          icon={<Ionicons name="lock-closed-outline" size={44} color={colors.brandLight} />}
          title="This area is for serving councillors"
          body={problem?.message}
        />
      ) : meetings === null ? (
        <Loading label="Loading your meetings…" />
      ) : meetings.length === 0 ? (
        <EmptyState
          icon={<Ionicons name="documents-outline" size={44} color={colors.brandLight} />}
          title="No meetings yet"
          body="Meetings appear here as soon as the governance team schedules them, and your papers arrive with the published agenda."
        />
      ) : (
        <>
          {/* A lead-in only when there is something to lead in to. A councillor
              who sits on every committee never reads this; one who does not
              would otherwise have to work out what the mark on two of their
              eleven cards means. */}
          {meetings.some((m) => !!m.agendaPublishedAt && m.packScope === 'public') && (
            <Text style={styles.lead}>
              Some of these are committees you are not a member of. Those meetings are still here, with their public
              agenda, and each one says so.
            </Text>
          )}
          {meetings.map((m) => (
            <MeetingCard
              key={m.id}
              m={m}
              onOpen={() => navigation.navigate('CouncillorMeetingPack', { id: m.id, reference: m.reference || undefined })}
            />
          ))}
        </>
      )}
    </Screen>
  );
}

/**
 * One meeting, and the three things a councillor has to be able to tell apart
 * without opening it.
 *
 *   OPEN IN FULL      — they are a member (or it is a council meeting, or they
 *                       are the Mayor, who is ex officio on every committee).
 *                       The closed-session count is marked in red and the pack
 *                       opens with the confidential business in it.
 *   PUBLIC AGENDA ONLY— they are not a member of that committee. The meeting is
 *                       still here, still openable, and marked as carrying only
 *                       the public agenda. Nothing about the withheld items is
 *                       on this card beyond how many there are.
 *   CANCELLED         — it did not go ahead.
 *
 * WHICH OF THE THREE IS THE SERVER'S TO SAY. `packScope` and
 * `mayReadConfidential` are read straight off the row; this card never works
 * entitlement out from committee membership, because that would put a second
 * copy of the rule in a screen, and the copy in the screen is the one that goes
 * stale without anybody noticing.
 */
function MeetingCard({ m, onOpen }: { m: CouncillorMeeting; onOpen: () => void }) {
  const styles = useStyles();
  const papersOut = !!m.agendaPublishedAt;
  const cancelled = !!m.isCancelled;
  // The server's answer, and the only test this card makes.
  const entitled = m.mayReadConfidential;
  // Public-agenda-only is worth SAYING only once there is an agenda to open.
  // Before that the honest answer is "your papers are not out yet", and two marks
  // competing to explain the same blank card explains neither. `entitled` is what
  // gates the closed-session COUNT, though, because a red "1 confidential" on a
  // pack that will never contain it is a promise the next screen breaks — and it
  // would have been drawn on exactly the rows where the agenda was still to come.
  const publicOnly = papersOut && m.packScope === 'public';
  const when = [shortDate(m.meetingDate), m.startTime].filter(Boolean).join(', ');
  // The body that is meeting, which for a committee meeting is the committee and
  // not the words "Committee Meeting". Until today this card showed no committee
  // at all, so three committees meeting in the same fortnight were three
  // identical rows.
  const bodyName = m.committeeName || m.meetingTypeName;
  const itemLine = m.items === 0
    ? 'No items on the agenda yet'
    : `${m.items} item${m.items === 1 ? '' : 's'}`;

  const body = (
    <>
      <View style={styles.top}>
        <View style={[styles.iconBox, cancelled && styles.iconBoxOff, publicOnly && !cancelled && styles.iconBoxPublic]}>
          <Ionicons
            name={cancelled ? 'close-circle' : publicOnly ? 'lock-closed' : 'documents'}
            size={22}
            color={cancelled ? colors.warn : publicOnly ? colors.brand : tint.purple.fg}
          />
        </View>
        <View style={styles.fill}>
          <Text style={styles.title}>{bodyName}</Text>
          <Text style={styles.subtitle}>{m.title}</Text>
          {!!m.committeeName && (
            <Text style={styles.kind}>{[m.meetingTypeName, m.committeeCode].filter(Boolean).join(' · ')}</Text>
          )}
        </View>
        {/* Cancelled is carried in the pill's colour as well as its word, so it
            reads as different in kind from "Agenda published" rather than as one
            more stage of an ordinary meeting. Never colour alone: the word is
            there, and so is the sentence below (WCAG 1.4.1). */}
        <StatusPill label={prettyStatus(m.status)} color={cancelled ? colors.warn : null} />
      </View>

      <Text style={styles.when}>{when}</Text>
      {!!m.location && <Text style={styles.where}>{m.location}</Text>}

      <View style={styles.divider} />

      <View style={styles.metaRow}>
        <Text style={styles.meta}>{itemLine}</Text>
        {/* The count of closed-session items belongs on the list, not only
            inside the pack: a councillor deciding where to read their papers
            should know before they open them that some of it is confidential.
            Only where they may actually READ it — a red "1 confidential" on a
            pack that will not contain it is a promise the next screen breaks. */}
        {entitled && m.confidentialItems > 0 && (
          <Tag text={`${m.confidentialItems} confidential`} fg={colors.danger} bg={colors.dangerBg} />
        )}
        {publicOnly && <Tag text="Public agenda only" fg={colors.brand} bg={colors.brandDim} />}
        {cancelled && <Tag text="Cancelled" fg={colors.warn} bg={colors.warnBg} />}
      </View>

      {cancelled && (
        <Text style={styles.cancelledLine}>
          This meeting was cancelled and did not go ahead.
          {papersOut ? ' The papers are still here, so you can see what had been listed.' : ''}
        </Text>
      )}

      {papersOut ? (
        <>
          <Text style={styles.action}>
            {publicOnly ? 'Open the public agenda' : 'Open your pack'}
            {m.minutesPublishedAt ? `. The published minutes are in it too.` : ''}
          </Text>
          {/* Said as a fact and nothing more. WHY it is not shown is one
              sentence, written by the product and rendered on the pack screen
              where the public agenda it refers to actually is. */}
          {publicOnly && m.confidentialItems > 0 && (
            <Text style={styles.pending}>
              {m.confidentialItems === 1
                ? '1 confidential item on this agenda is not shown to you.'
                : `${m.confidentialItems} confidential items on this agenda are not shown to you.`}{' '}
              Open it to see why.
            </Text>
          )}
        </>
      ) : (
        // Disabled said in words. A greyed-out "Open" would leave a councillor
        // tapping a control that does nothing and guessing why; this says which
        // step has not happened and what will make it happen.
        <Text style={styles.pending}>
          Your papers are not out yet. They appear here the moment the governance team publishes the agenda.
        </Text>
      )}
    </>
  );

  if (!papersOut) return <View style={[styles.card, cancelled && styles.cardCancelled]}>{body}</View>;
  // The accessible name has to carry the same three distinctions the card draws,
  // because a screen-reader user hears the name and decides on it: which body is
  // meeting, whether the meeting happened, and whether the pack is the whole of
  // it or only the public half.
  const label = [
    publicOnly ? `Open the public agenda for ${bodyName}` : `Open the meeting pack for ${bodyName}`,
    when,
    cancelled ? 'this meeting was cancelled' : null,
    publicOnly
      ? 'public agenda only, the confidential business is not shown to you'
      : m.confidentialItems > 0
        ? `including ${m.confidentialItems} confidential item${m.confidentialItems === 1 ? '' : 's'}`
        : null,
  ].filter(Boolean).join(', ');
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [
        styles.card,
        cancelled && styles.cardCancelled,
        pressed && styles.pressed,
      ]}
      onPress={onOpen}
    >
      {body}
    </Pressable>
  );
}

const useStyles = makeStyles(() => ({
  card: { backgroundColor: colors.card, borderRadius: radius.md, padding: spacing(4), marginBottom: spacing(3), ...shadow.card },
  /* The third carrier of "cancelled", after the word in the pill and the sentence
     in the card. Never the only one (WCAG 1.4.1). */
  cardCancelled: { borderLeftWidth: 3, borderLeftColor: colors.warn },
  top: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  iconBox: { width: 44, height: 44, borderRadius: 10, backgroundColor: tint.purple.bg, alignItems: 'center', justifyContent: 'center' },
  iconBoxOff: { backgroundColor: colors.warnBg },
  iconBoxPublic: { backgroundColor: colors.brandDim },
  title: { fontSize: fs(16), fontWeight: '600', color: colors.text },
  subtitle: { color: colors.textDim, fontSize: fs(13), marginTop: 2 },
  kind: { color: colors.textDim, fontSize: fs(12), marginTop: 2 },
  lead: { color: colors.textDim, fontSize: fs(13), lineHeight: 19, marginBottom: spacing(3) },
  cancelledLine: { color: colors.warn, fontSize: fs(13), lineHeight: 19, marginTop: spacing(3), fontWeight: '600' },
  when: { color: colors.text, fontSize: fs(13.5), marginTop: spacing(3), fontWeight: '600' },
  where: { color: colors.textDim, fontSize: fs(13), marginTop: 2 },
  divider: { height: 1, backgroundColor: colors.line, marginVertical: spacing(3) },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
  meta: { color: colors.textDim, fontSize: fs(13) },
  action: { color: colors.brand, fontSize: fs(13.5), fontWeight: '600', marginTop: spacing(3) },
  pending: { color: colors.textDim, fontSize: fs(13), lineHeight: 19, marginTop: spacing(3) },
  /* moved from inline styles (Styling R3) */
  bottom2: { marginBottom: spacing(2) },
  fill: { flex: 1 },
  pressed: { backgroundColor: colors.brandDim },
}));
