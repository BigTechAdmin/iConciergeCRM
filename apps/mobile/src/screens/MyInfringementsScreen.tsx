import React, { useCallback, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { Ionicons } from '../components/icons';
import { colors, radius, spacing, type, makeStyles, fs } from '../theme';
import { Screen } from '../components/Screen';
import { Banner, Card, EmptyState, Lede, Loading, StatusPill } from '../components/ui';
import { portal } from '../api/portal';
import { money, shortDate } from '../util/format';
import type { ResidentInfringement } from '../api/types';
import type { AppScreenProps } from '../navigation/types';

/**
 * The penalty notices issued to this person.
 *
 * ---- WHAT THIS SCREEN IS FOR ----------------------------------------------
 * It is the one screen in this app a person opens while they are annoyed, and
 * the design follows from that. Four facts, in this order, because it is the
 * order they are asked in: WHAT it was for, WHEN it happened, WHAT is owed, and
 * BY WHEN. Everything else is one tap away.
 *
 * ---- WHAT IT WILL NOT SHOW -----------------------------------------------
 * A DRAFT. A notice nobody has issued has not been issued to anybody, and
 * showing one would tell a person they had been fined before the council had
 * decided to fine them. The server filters them out; this screen could not show
 * one if it tried.
 *
 * THE OFFICER'S NAME. A penalty notice names the council, not the individual who
 * wrote it, and councils take the officer's name off what a resident is shown
 * because of what has happened to rangers who were named. The resident
 * projection on the server does not carry the field at all.
 *
 * SOMEBODY ELSE'S NOTICE. Every read is scoped on the server to the signed-in
 * resident's own customer_id, and naming another person's notice id answers 404
 * rather than telling the caller that a notice with that id exists.
 */

/** The tone each state is drawn in. Overdue is the only red, and it is red
 *  because it is the state the person can still do something about. */
function tone(n: ResidentInfringement): { label: string; color: string } {
  const overdue = !!n.dueDate && Number(n.outstanding) > 0 && n.dueDate < new Date().toISOString().slice(0, 10);
  if (n.status === 'withdrawn') return { label: 'Withdrawn', color: colors.textDim };
  if (n.status === 'cautioned') return { label: 'Caution given', color: colors.textDim };
  if (n.status === 'paid' || Number(n.outstanding) <= 0) return { label: 'Paid', color: colors.success };
  if (n.status === 'under_review') return { label: 'Under review', color: colors.brand };
  if (n.status === 'court_elected') return { label: 'With a court', color: colors.brand };
  if (n.status === 'referred') return { label: 'Referred', color: colors.danger };
  if (overdue) return { label: 'Overdue', color: colors.danger };
  return { label: 'To pay', color: colors.warn };
}

export function MyInfringementsScreen({ navigation }: AppScreenProps<'MyInfringements'>) {
  const styles = useStyles();
  const [rows, setRows] = useState<ResidentInfringement[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try { setError(null); setRows(await portal.myInfringements()); }
    catch (e: any) { setRows([]); setError(e?.message || 'Could not load your penalty notices.'); }
  }, []);
  /* On focus rather than once: a notice paid at the counter, withdrawn on
     review, or issued this morning all change this list while the app is open,
     and a list that is right only on the first load is a list that tells
     somebody they still owe money they have paid. */
  useFocusEffect(useCallback(() => { load(); }, [load]));

  if (!rows) return <Screen title="Penalty notices" scroll={false}><Loading label="Loading…" /></Screen>;

  const owing = rows.reduce((t, r) => t + Math.max(0, Number(r.outstanding) || 0), 0);

  return (
    <Screen title="Penalty notices" refreshing={refreshing}
      onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }}>
      <Banner kind="error">{error}</Banner>

      {rows.length === 0 && !error && (
        <EmptyState icon={<Ionicons name="document-text-outline" size={34} color={colors.textDim} />}
          title="You have no penalty notices"
          body="Any notice the council issues to you appears here, with what it was for, what is owed and by when." />
      )}

      {rows.length > 0 && (
        <>
          <Lede>
            {owing > 0
              ? `You have ${money(owing)} outstanding. Open a notice to see what it was for and to pay it.`
              : 'Nothing is outstanding. Your notices are kept here so you can see what happened to each one.'}
          </Lede>
          {rows.map((n) => {
            const t = tone(n);
            return (
              <Pressable key={n.id} onPress={() => navigation.navigate('MyInfringement', { id: n.id })}
                accessibilityRole="button"
                accessibilityLabel={`Penalty notice ${n.noticeNumber}, ${n.offence}, ${t.label}${Number(n.outstanding) > 0 ? `, ${money(n.outstanding)} to pay` : ''}`}>
                <Card>
                  <View style={styles.head}>
                    <Text style={styles.number}>{n.noticeNumber}</Text>
                    <StatusPill label={t.label} color={t.color} />
                  </View>
                  <Text style={styles.offence}>{n.offence}</Text>
                  <Text style={styles.meta}>
                    {shortDate(n.offenceAt)}
                    {n.locationText ? ` · ${n.locationText}` : ''}
                    {n.plate ? ` · ${n.plate}` : ''}
                  </Text>
                  <View style={styles.rule} />
                  <View style={styles.foot}>
                    <Text style={styles.amount}>
                      {Number(n.outstanding) > 0 ? `${money(n.outstanding)} to pay` : money(n.amount)}
                    </Text>
                    {/* The due date is the fact people most often ring about, so
                        it is on the card and not only on the detail. It is left
                        off entirely where there is nothing to pay, because a
                        past date beside a settled notice reads as a problem. */}
                    {Number(n.outstanding) > 0 && !!n.dueDate && (
                      <Text style={[styles.due, t.label === 'Overdue' && styles.danger]}>
                        {t.label === 'Overdue' ? `was due ${shortDate(n.dueDate)}` : `due ${shortDate(n.dueDate)}`}
                      </Text>
                    )}
                  </View>
                </Card>
              </Pressable>
            );
          })}
        </>
      )}
    </Screen>
  );
}

const useStyles = makeStyles(() => ({
  head: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: spacing(2) },
  number: { ...(type.label as any), color: colors.brand, letterSpacing: 0.4 },
  offence: { ...(type.body as any), color: colors.text, fontWeight: '600', marginTop: 4 },
  meta: { color: colors.textDim, fontSize: fs(12.5), lineHeight: 18, marginTop: 2 },
  rule: { height: 1, backgroundColor: colors.line, marginVertical: spacing(2), borderRadius: radius.sm },
  foot: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: spacing(2) },
  amount: { color: colors.text, fontSize: fs(15), fontWeight: '700' },
  due: { color: colors.textDim, fontSize: fs(12.5) },
  /* moved from inline styles (Styling R3) */
  danger: { color: colors.danger },
}));
