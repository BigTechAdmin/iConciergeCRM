import React, { useCallback, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { Ionicons } from '../components/icons';
import { colors, radius, spacing, type, makeStyles, fs } from '../theme';
import { Screen } from '../components/Screen';
import { Banner, Button, Card, EmptyState, Lede, Loading, StatusPill } from '../components/ui';
import { MyApplications } from './ResidentApplyScreen';
import { portal } from '../api/portal';
import { shortDate } from '../util/format';
import type { ResidentFireBuilding } from '../api/types';
import type { AppScreenProps } from '../navigation/types';

/**
 * The buildings this person owns that carry a fire safety schedule.
 *
 * ---- WHAT THIS SCREEN IS FOR ----------------------------------------------
 * One question again: when is the annual statement due. A statement is the
 * owner's own yearly certification, on an accredited practitioner's assessment,
 * that every measure on the schedule still performs to the standard the schedule
 * specifies. Missing one is the commonest fire safety breach a council deals
 * with, and almost always because nobody knew the date.
 *
 * ---- WHY A BUILDING WITH NO MEASURES SAYS SO -----------------------------
 * If the council has not recorded the measures on the schedule, it cannot tell
 * the owner what a statement has to certify, and an owner who engages a
 * practitioner without the schedule gets an assessment of the wrong things. The
 * card says to ask the council for the schedule rather than showing a blank.
 *
 * ---- WHAT IS DELIBERATELY NOT HERE ---------------------------------------
 * ANY OTHER OWNER'S BUILDING: every read is scoped on the server to this
 * account.
 * THE COUNCIL'S CHECKS against a lodged statement. Those are an officer's
 * working list. What an owner is shown is what the council actually said to
 * them, which is the reason a statement was returned.
 */

function tone(b: ResidentFireBuilding): { label: string; color: string } {
  if (b.status !== 'active') return { label: 'No schedule', color: colors.textDim };
  if (b.overdue) return { label: 'Statement overdue', color: colors.danger };
  if (!b.lastAcceptedOn) return { label: 'None lodged yet', color: colors.warn };
  return { label: 'Up to date', color: colors.success };
}

export function MyFireSafetyScreen({ navigation }: AppScreenProps<'MyFireSafety'>) {
  const styles = useStyles();
  const [rows, setRows] = useState<ResidentFireBuilding[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try { setError(null); setRows(await portal.myFireBuildings()); }
    catch (e: any) { setRows([]); setError(e?.message || 'Could not load your buildings.'); }
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  if (!rows) return <Screen title="Fire safety" scroll={false}><Loading label="Loading…" /></Screen>;

  const overdue = rows.filter((r) => r.overdue).length;
  const noSchedule = rows.filter((r) => r.status === 'active' && r.measures === 0).length;

  return (
    <Screen title="Fire safety" refreshing={refreshing}
      onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }}>
      <Banner kind="error">{error}</Banner>
      {/* Applying from the app (16 November): the resident can start one here, and sees its progress below. */}
      <Button title="Add my building" onPress={() => navigation.navigate('ResidentApply', { kind: 'fire_building' })} />
      <MyApplications kinds={['fire_building']} />

      {rows.length === 0 && !error && (
        <EmptyState icon={<Ionicons name="flame-outline" size={34} color={colors.textDim} />}
          title="No buildings are on your account"
          body="If you own a building that carries a fire safety schedule, the council's record of it would appear here: the measures on the schedule, the statements lodged, and when the next one is due. If you own one and it is not showing, add it with the button above and the council will add it to your account." />
      )}

      {rows.length > 0 && (
        <>
          <Lede>
            {overdue > 0
              ? 'An annual fire safety statement is overdue. Open the building to see every measure the statement has to cover, so that the practitioner you engage assesses the right things.'
              : noSchedule > 0
                ? 'Open a building to see when its statement is due. The council has not recorded the measures for all of these, and without them it cannot tell you what a statement has to certify.'
                : 'Open a building to see the measures on its schedule, the statements already lodged, and when the next one is due.'}
          </Lede>
          {rows.map((b) => {
            const t = tone(b);
            return (
              <Pressable key={b.id} onPress={() => navigation.navigate('MyFireSafetyDetail', { id: b.id })}
                accessibilityRole="button"
                accessibilityLabel={`${b.name}, ${t.label}`}>
                <Card>
                  <View style={styles.head}>
                    <Text style={styles.name}>{b.name}</Text>
                    <StatusPill label={t.label} color={t.color} />
                  </View>
                  <Text style={styles.meta}>
                    {b.buildingNumber}
                    {b.address ? ` · ${b.address}` : ''}
                  </Text>
                  <View style={styles.rule} />
                  <Row label="Next statement due"
                    value={b.statementDueOn ? shortDate(b.statementDueOn) : 'The council holds no current schedule'}
                    bad={b.overdue} />
                  <Row label="Last one accepted"
                    value={b.lastAcceptedOn
                      ? shortDate(b.lastAcceptedOn)
                      : 'The council has not accepted a statement for this building'}
                    bad={!b.lastAcceptedOn && b.status === 'active'} />
                  <Row label="Measures to certify"
                    value={b.measures > 0
                      ? `${b.measures}${b.criticalMeasures > 0 ? `, ${b.criticalMeasures} assessed more often than yearly` : ''}`
                      : 'None recorded. Ask the council for the schedule.'}
                    bad={b.measures === 0 && b.status === 'active'} />
                </Card>
              </Pressable>
            );
          })}
        </>
      )}
    </Screen>
  );
}

function Row({ label, value, bad }: { label: string; value: any; bad?: boolean }) {
  const styles = useStyles();
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={[styles.rowValue, bad && styles.dangerBold]}>{value ?? '—'}</Text>
    </View>
  );
}

const useStyles = makeStyles(() => ({
  head: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: spacing(2) },
  name: { ...(type.h3 as any), color: colors.text, flexShrink: 1 },
  meta: { color: colors.textDim, fontSize: fs(12.5), lineHeight: 18, marginTop: 2 },
  rule: { height: 1, backgroundColor: colors.line, marginVertical: spacing(2), borderRadius: radius.sm },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', paddingVertical: 3 },
  rowLabel: { color: colors.textDim, fontSize: fs(13), flex: 1, paddingRight: spacing(3) },
  rowValue: { color: colors.text, fontSize: fs(13.5), textAlign: 'right', flexShrink: 1 },
  /* moved from inline styles (Styling R3) */
  dangerBold: { color: colors.danger, fontWeight: '700' },
}));
