import React, { useCallback, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '../components/icons';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, shadow, spacing, statusPill, type, makeStyles, fs } from '../theme';
import { Banner, EmptyState, Loading } from '../components/ui';
import { ConfidentialChip, Tag, WithheldLine } from '../components/governance';
import { Screen } from '../components/Screen';
import { portal } from '../api/portal';
import { useAuth } from '../auth/AuthContext';
import { noteCouncillorProblem, type CouncillorProblem } from '../auth/councillorAccess';
import { prettyStatus, shortDate } from '../util/format';
import type { CouncillorRequestOutcome } from '../api/types';
import type { AppScreenProps } from '../navigation/types';

/**
 * What became of the requests this councillor lodged.
 *
 * The Councillor Requests screen answers "where is it up to"; this one answers
 * the question that comes after, which the module was built to answer and which
 * nothing in the app was asking: did it become a report, a resolution, or an
 * action somebody is now accountable for. The links are read from the governance
 * module's own link table, so nothing here is a second copy of the request.
 *
 * A request with nothing linked to it yet is still listed, and says so. Leaving
 * it out would look like the request had been lost.
 *
 * ============ AND THE SAME RULE ONE STEP FURTHER IN =======================
 *
 * The answer to a councillor's request is often a report to a committee's closed
 * session, so this screen carries closed-session business more often than any
 * other on this surface. The API withholds it now — the title of a confidential
 * report, the body and outcome of a confidential resolution, the title of an
 * action that springs from one — and hands back a sentence in its place.
 *
 * This screen used to throw that sentence away. Every line was built as
 * `[reference, title].filter(Boolean).join('. ')` and the resolution body was
 * guarded with `{!!res.body && …}`, so a withheld record degraded to a bare
 * reference with NOTHING said about why: no leak, and nothing a councillor could
 * read as anything but a broken product. The citation the server kept on purpose
 * — the reference, the resolution number, the status, the due date, the assignee
 * — is still there and still useful, and where the content would have been there
 * is now <WithheldLine> with the server's own sentence in it.
 */
export function CouncillorRequestOutcomesScreen({ navigation }: AppScreenProps<'CouncillorRequestOutcomes'>) {
  const { isModuleOn } = useAuth();
  const [rows, setRows] = useState<CouncillorRequestOutcome[] | null>(null);
  const [problem, setProblem] = useState<CouncillorProblem | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  // The council can switch the Councillor Requests module off. The outcomes
  // still exist and are still worth reading, but the door through to the
  // request itself must not be drawn, because that screen's endpoints refuse
  // when the module is off and a button that opens an error is worse than no
  // button.
  const canOpenRequest = isModuleOn('councillor_requests');

  const load = useCallback(async () => {
    try {
      setProblem(null);
      setRows(await portal.councillorRequestOutcomes());
    } catch (e) {
      setProblem(noteCouncillorProblem(e));
      setRows([]);
    }
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const onRefresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };

  const refused = problem?.kind === 'not-entitled';

  return (
    <Screen title="What Came Of My Requests" refreshing={refreshing} onRefresh={onRefresh}>
      <Banner kind="error">{problem?.kind === 'failed' ? problem.message : null}</Banner>

      {refused ? (
        <EmptyState
          icon={<Ionicons name="lock-closed-outline" size={44} color={colors.brandLight} />}
          title="This area is for serving councillors"
          body={problem?.message}
        />
      ) : rows === null ? (
        <Loading label="Loading your requests…" />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={<Ionicons name="library-outline" size={44} color={colors.brandLight} />}
          title="No requests yet"
          body="Lodge a councillor request and this is where you will see whether it became a report to a meeting, a resolution, or an action somebody is accountable for."
        />
      ) : (
        rows.map((r) => (
          <OutcomeCard
            key={r.requestId}
            r={r}
            onOpen={canOpenRequest
              ? () => navigation.navigate('CouncillorRequestDetail', { id: r.requestId, reference: r.reference })
              : undefined}
          />
        ))
      )}
    </Screen>
  );
}

function OutcomeCard({ r, onOpen }: { r: CouncillorRequestOutcome; onOpen?: () => void }) {
  const styles = useStyles();
  // json_agg answers NULL rather than an empty array when nothing matched, so
  // each list is defaulted before anything counts or maps over it.
  const reports = r.reports || [];
  const resolutions = r.resolutions || [];
  const actions = r.actions || [];
  const nothingYet = !reports.length && !resolutions.length && !actions.length;
  const pill = statusPill({ status: r.requestStatus });

  const body = (
    <>
      <View style={styles.top}>
        <View style={styles.fill}>
          <Text style={styles.reference}>Request {r.reference}</Text>
          <Text style={styles.lodged}>Lodged {shortDate(r.lodgedAt)}</Text>
        </View>
        <View style={[styles.pill, { backgroundColor: pill.bg }]}>
          <Text style={[styles.pillText, { color: pill.fg }]}>{pill.label.toUpperCase()}</Text>
        </View>
      </View>

      {!!r.description && <Text style={styles.desc} numberOfLines={3}>{r.description}</Text>}

      <View style={styles.divider} />

      {nothingYet ? (
        <Text style={styles.pending}>
          Nothing formal has come of this one yet. It is with the organisation, and anything it becomes
          will be listed here.
        </Text>
      ) : (
        <>
          {reports.length > 0 && (
            <View style={styles.block}>
              <Text style={styles.blockTitle}>{reports.length === 1 ? 'Report' : 'Reports'}</Text>
              {reports.map((rep) => {
                // The reference is what survives withholding, so it carries the
                // line on its own — and the word "Report" goes in front of it,
                // because a bare "GOV-241" sitting where a title used to be is
                // the blank field this app is written to avoid. Worked out here
                // rather than inline so that the line a councillor SEES and the
                // accessible name cannot drift apart: a screen reader reading
                // "GOV-241" and stopping has told them nothing.
                const reportLine = rep.confidentialWithheld
                  ? `Report ${rep.reference || ''}`.trim()
                  : [rep.reference, rep.title].filter(Boolean).join('. ');
                return (
                <View key={rep.reportId} style={styles.line}>
                  <Text
                    style={styles.lineTitle}
                    accessibilityLabel={rep.confidentialWithheld ? `${reportLine}. Title not shown.` : undefined}
                  >
                    {reportLine}
                  </Text>
                  <WithheldLine reason={rep.confidentialWithheld ? rep.confidentialWithheldReason : null} />
                  <View style={styles.chips}>
                    <Tag text={prettyStatus(rep.status)} />
                    {/* A report written on a councillor's own request can be
                        confidential, and the member is entitled to know that it
                        is. The mark is all that is shown: the report itself is
                        in the pack for the meeting it goes to. */}
                    {rep.isConfidential && <ConfidentialChip />}
                  </View>
                </View>
                );
              })}
            </View>
          )}

          {resolutions.length > 0 && (
            <View style={styles.block}>
              <Text style={styles.blockTitle}>{resolutions.length === 1 ? 'Resolution' : 'Resolutions'}</Text>
              {resolutions.map((res) => (
                <View key={res.resolutionId} style={styles.line}>
                  <Text style={styles.lineTitle}>
                    {[res.resolutionNo ? `Resolution ${res.resolutionNo}` : null, shortDate(res.meetingDate)].filter(Boolean).join(' · ')}
                  </Text>
                  <View style={styles.chips}>
                    {!!res.outcome && <Tag text={prettyStatus(res.outcome)} />}
                    {res.isConfidential && <ConfidentialChip />}
                  </View>
                  {/* Where the resolution's words would have been. The outcome
                      chip above is absent on a withheld record for the same
                      reason — "carried" is part of what was resolved — so this
                      sentence is the only thing standing in for both. */}
                  <WithheldLine reason={res.confidentialWithheld ? res.confidentialWithheldReason : null} />
                  {!!res.body && <Text style={styles.lineBody} numberOfLines={4}>{res.body}</Text>}
                </View>
              ))}
            </View>
          )}

          {actions.length > 0 && (
            <View style={styles.block}>
              <Text style={styles.blockTitle}>{actions.length === 1 ? 'Action' : 'Actions'}</Text>
              {actions.map((a) => {
                // Same shape as the report line above, and the same reason.
                const actionLine = a.confidentialWithheld
                  ? `Action ${a.reference || ''}`.trim()
                  : [a.reference, a.title].filter(Boolean).join('. ');
                return (
                <View key={a.actionId} style={styles.line}>
                  <Text
                    style={styles.lineTitle}
                    accessibilityLabel={a.confidentialWithheld ? `${actionLine}. What it requires is not shown.` : undefined}
                  >
                    {actionLine}
                  </Text>
                  <WithheldLine reason={a.confidentialWithheld ? a.confidentialWithheldReason : null} />
                  <View style={styles.chips}>
                    <Tag text={prettyStatus(a.status)} />
                    {!!a.dueDate && <Tag text={`Due ${shortDate(a.dueDate)}`} />}
                  </View>
                  {!!a.assignedTo && <Text style={styles.lineBody}>With {a.assignedTo}</Text>}
                </View>
                );
              })}
            </View>
          )}
        </>
      )}

      {onOpen && <Text style={styles.action}>Open the request</Text>}
    </>
  );

  if (!onOpen) return <View style={styles.card}>{body}</View>;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Open councillor request ${r.reference}`}
      style={({ pressed }) => [styles.card, pressed && styles.pressed]}
      onPress={onOpen}
    >
      {body}
    </Pressable>
  );
}

const useStyles = makeStyles(() => ({
  card: { backgroundColor: colors.card, borderRadius: radius.md, padding: spacing(4), marginBottom: spacing(3), ...shadow.card },
  top: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  reference: { fontSize: fs(16), fontWeight: '600', color: colors.text },
  lodged: { color: colors.textDim, fontSize: fs(12.5), marginTop: 2 },
  pill: { borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 3, alignSelf: 'flex-start' },
  pillText: { fontSize: fs(11), fontWeight: '700', letterSpacing: 0.3 },
  desc: { color: colors.text, fontSize: fs(13.5), lineHeight: 19, marginTop: spacing(3) },
  divider: { height: 1, backgroundColor: colors.line, marginVertical: spacing(3) },
  pending: { color: colors.textDim, fontSize: fs(13), lineHeight: 19 },
  block: { marginBottom: spacing(3) },
  blockTitle: { ...type.label, color: colors.brand, textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: spacing(2) },
  line: { marginBottom: spacing(3) },
  lineTitle: { color: colors.text, fontSize: fs(14), fontWeight: '600', lineHeight: 20 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: spacing(2) },
  lineBody: { color: colors.textDim, fontSize: fs(13), lineHeight: 19, marginTop: spacing(2) },
  action: { color: colors.brand, fontSize: fs(13.5), fontWeight: '600', marginTop: spacing(2) },
  /* moved from inline styles (Styling R3) */
  fill: { flex: 1 },
  pressed: { backgroundColor: colors.brandDim },
}));
