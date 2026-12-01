import React, { useCallback, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { Ionicons } from '../components/icons';
import { colors, radius, spacing, type, makeStyles, fs } from '../theme';
import { Screen } from '../components/Screen';
import { PillButton, PillRow } from '../components/inputs';
import { Banner, Card, EmptyState, Lede, Loading, StatusPill } from '../components/ui';
import { portal } from '../api/portal';
import { money, shortDate } from '../util/format';
import type { ResidentOrder } from '../api/types';
import type { AppScreenProps } from '../navigation/types';

/**
 * The orders and notices this person has been given.
 *
 * ---- WHAT THIS SCREEN IS FOR ----------------------------------------------
 * A council that is about to order somebody to do something has to tell them
 * first and give them a period to say something about it. That period is the
 * single most time-critical thing in this app: a fortnight, running, with a
 * consequence at the end of it. So the list leads with what has to happen and
 * by when, and a matter the person can still answer is the loudest row on it.
 *
 * ---- WHAT IS DELIBERATELY NOT HERE ---------------------------------------
 * WHOEVER REPORTED IT. An order very often begins with a neighbour's report.
 * The council's own file keeps the link to that request and no route here reads
 * it, because a recipient who can see which request produced the order can work
 * out who reported them, and in a neighbour dispute that is the fact that turns
 * a tidy-up notice into something worse.
 *
 * WHO ELSE WAS SERVED. One order is served on everybody who has to get it: the
 * owner, the occupier, the builder, the certifier. That is the council's record,
 * not this person's.
 */

function tone(o: ResidentOrder): { label: string; color: string } {
  if (o.stage === 'not_given') return { label: 'No order given', color: colors.success };
  if (o.stage === 'withdrawn') return { label: 'Withdrawn', color: colors.success };
  if (o.stage === 'revoked') return { label: 'Revoked', color: colors.success };
  if (o.stage === 'set_aside') return { label: 'Set aside', color: colors.textDim };
  if (o.stage === 'intention') {
    return o.representationsOpen
      ? { label: 'You can respond', color: colors.warn }
      : { label: 'With the council', color: colors.textDim };
  }
  if (Number(o.outstanding) > 0) return { label: 'To pay', color: colors.warn };
  if (o.compliance === 'complied') return { label: 'Complied with', color: colors.success };
  const over = !!o.complyBy && o.complyBy < new Date().toISOString().slice(0, 10);
  if (over) return { label: 'Overdue', color: colors.danger };
  return { label: 'To be done', color: colors.warn };
}

export function MyOrdersScreen({ navigation }: AppScreenProps<'MyOrders'>) {
  const styles = useStyles();
  const [rows, setRows] = useState<ResidentOrder[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try { setError(null); setRows(await portal.myOrders()); }
    catch (e: any) { setRows([]); setError(e?.message || 'Could not load your orders and notices.'); }
  }, []);
  /* On focus rather than once: a period can close, an inspection can record
     compliance, and the council can decide not to give the order, all while the
     app is open. A list that is right only on the first load is a list that
     tells somebody they still have a week when the week has gone. */
  useFocusEffect(useCallback(() => { load(); }, [load]));

  if (!rows) return <Screen title="Orders & notices" scroll={false}><Loading label="Loading…" /></Screen>;

  const canAnswer = rows.filter((r) => r.representationsOpen).length;
  const owing = rows.reduce((t, r) => t + Math.max(0, Number(r.outstanding) || 0), 0);
  const toDo = rows.filter((r) => r.stage === 'given' && r.compliance !== 'complied').length;

  return (
    <Screen title="Orders & notices" refreshing={refreshing}
      onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }}>
      <Banner kind="error">{error}</Banner>
      {/* 21c: property the council has impounded, and surrendering a vehicle. */}
      <PillRow>
        <PillButton title="Impounded property and vehicles" onPress={() => navigation.navigate('Impounded')} />
      </PillRow>

      {rows.length === 0 && !error && (
        <EmptyState icon={<Ionicons name="document-text-outline" size={34} color={colors.textDim} />}
          title="The council has not given you any orders or notices"
          body="If the council ever proposes to order you to do something, it has to tell you first and give you a period to respond. Anything of that kind would appear here, with what it requires and by when." />
      )}

      {rows.length > 0 && (
        <>
          <Lede>
            {canAnswer > 0
              ? `${canAnswer === 1 ? 'One of these is a proposal you can still respond to' : `${canAnswer} of these are proposals you can still respond to`}. Open it to read what the council proposes and say anything you would like it to consider before it decides.`
              : owing > 0
                ? `You have ${money(owing)} outstanding for work the council carried out. Open the order to see what it was for and to pay it.`
                : toDo > 0
                  ? `${toDo === 1 ? 'One order' : `${toDo} orders`} still ${toDo === 1 ? 'has' : 'have'} something to be done. Open one to see what it requires and by when.`
                  : 'Nothing here needs anything from you.'}
          </Lede>
          {rows.map((o) => {
            const t = tone(o);
            const over = o.stage === 'given' && o.compliance !== 'complied'
              && !!o.complyBy && o.complyBy < new Date().toISOString().slice(0, 10);
            return (
              <Pressable key={o.id} onPress={() => navigation.navigate('MyOrder', { id: o.id })}
                accessibilityRole="button"
                accessibilityLabel={`${o.orderNumber}, ${o.orderTypeName}, ${t.label}${Number(o.outstanding) > 0 ? `, ${money(o.outstanding)} to pay` : ''}`}>
                <Card>
                  <View style={styles.head}>
                    <Text style={styles.name}>{o.orderTypeName}</Text>
                    <StatusPill label={t.label} color={t.color} />
                  </View>
                  <Text style={styles.meta}>
                    {o.orderNumber}
                    {o.locationText ? ` · ${o.locationText}` : ''}
                    {o.isEmergency ? ' · given as an emergency' : ''}
                  </Text>
                  <View style={styles.rule} />
                  {/* THE DATE THAT MATTERS, AND ONLY THAT ONE. At the proposal
                      stage it is the day the person can answer until; once the
                      order is given it is the day the work has to be done by.
                      Showing both at once is how somebody answers the wrong
                      question. */}
                  {o.stage === 'intention' && o.representationsCloseOn && (
                    <Row label={o.representationsOpen ? 'You can respond until' : 'Responses closed'}
                      value={shortDate(o.representationsCloseOn)}
                      bad={o.representationsOpen} />
                  )}
                  {o.stage === 'given' && o.complyBy && (
                    <Row label="To be done by" value={shortDate(o.complyBy)} bad={over} />
                  )}
                  {o.stage === 'given' && (
                    <Row label="The council has recorded"
                      value={o.compliance === 'complied' ? 'Complied with'
                        : o.compliance === 'part_complied' ? 'Partly complied with'
                        : o.compliance === 'not_complied' ? 'Not complied with'
                        : 'Not yet inspected'}
                      bad={o.compliance === 'not_complied'} />
                  )}
                  {Number(o.outstanding) > 0 && <Row label="To pay" value={money(o.outstanding)} bad />}
                </Card>
              </Pressable>
            );
          })}
        </>
      )}
    </Screen>
  );
}

function Row({ label, value, bad }: { label: string; value: string; bad?: boolean }) {
  const styles = useStyles();
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={[styles.rowValue, bad && styles.dangerBold]}>{value}</Text>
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
