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
import type { ResidentPool } from '../api/types';
import type { AppScreenProps } from '../navigation/types';

/**
 * The pools this person owns.
 *
 * ---- WHAT THIS SCREEN IS FOR ----------------------------------------------
 * One question: when does mine run out. A certificate of compliance has a date
 * on it, the pool goes back onto the council's programme the day it expires, and
 * a property with a pool cannot be sold or leased without a basis. So the card
 * leads with the certificate and its expiry, and everything else is below it.
 *
 * ---- WHY THERE IS NO "THE GATE IS FIXED" BUTTON ---------------------------
 * It looks like a kindness and it is not. Only an inspection makes a pool
 * compliant, because the point of a barrier is that somebody stood at it and
 * tried the gate. A button here would let an owner mark their own pool safe, and
 * the next person to rely on that record would be a purchaser or a coroner. The
 * detail screen shows what has to be done and says to ring the council when it
 * is done.
 *
 * ---- WHY REGISTRATION IS SAID SEPARATELY ----------------------------------
 * Registering a pool on the NSW Swimming Pool Register is the owner's own duty
 * and it is NOT the same thing as having the barrier certified. It is the single
 * commonest confusion at a council counter, so where the council has no
 * registration number the card says so in those words rather than leaving a
 * blank field for somebody to read as "nothing to do".
 *
 * ---- WHAT IS DELIBERATELY NOT HERE ---------------------------------------
 * ANY OTHER OWNER'S POOL: every read is scoped on the server to this account.
 * THE OFFICER'S NAME, on the same reasoning as an order and a penalty notice. A
 * private certifier IS named, because the owner engaged them.
 * THE COUNCIL'S GROUNDS FOR AN EXEMPTION, and who granted it. That an exemption
 * exists and when it is reviewed is the owner's business; the council's
 * reasoning is the council's record of its own decision.
 */

const KIND: Record<string, string> = {
  in_ground: 'In-ground pool',
  above_ground: 'Above-ground pool',
  indoor: 'Indoor pool',
  spa_pool: 'Spa pool',
  swim_spa: 'Swim spa',
  portable: 'Portable pool',
  other: 'Swimming pool',
};

function tone(p: ResidentPool): { label: string; color: string } {
  if (p.status !== 'active') return { label: 'Off the register', color: colors.textDim };
  if (p.exempt) return { label: 'Exempt', color: colors.textDim };
  if (p.certificateCurrent) return { label: 'Certificate current', color: colors.success };
  if (p.openMatters > 0) return { label: `${p.openMatters} to put right`, color: colors.danger };
  if (p.certificateNumber) return { label: 'Certificate expired', color: colors.danger };
  return { label: 'No certificate', color: colors.warn };
}

export function MyPoolScreen({ navigation }: AppScreenProps<'MyPool'>) {
  const styles = useStyles();
  const [rows, setRows] = useState<ResidentPool[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try { setError(null); setRows(await portal.myPools()); }
    catch (e: any) { setRows([]); setError(e?.message || 'Could not load your pools.'); }
  }, []);
  /* On focus rather than once. An inspection can happen and a certificate can
     be issued while the app is open, and a screen that is right only on its
     first load is one that tells somebody their certificate is current after it
     has run out. */
  useFocusEffect(useCallback(() => { load(); }, [load]));

  if (!rows) return <Screen title="My pool" scroll={false}><Loading label="Loading…" /></Screen>;

  const unregistered = rows.filter((r) => r.status === 'active' && !r.stateRegisterRef).length;
  const expired = rows.filter((r) => r.status === 'active' && r.certificateNumber && !r.certificateCurrent).length;

  return (
    <Screen title="My pool" refreshing={refreshing}
      onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }}>
      <Banner kind="error">{error}</Banner>
      {/* Applying from the app (16 November): the resident can start one here, and sees its progress below. */}
      <Button title="Add my pool" onPress={() => navigation.navigate('ResidentApply', { kind: 'pool' })} />
      <MyApplications kinds={['pool', 'pool_inspection']} />

      {rows.length === 0 && !error && (
        <EmptyState icon={<Ionicons name="water-outline" size={34} color={colors.textDim} />}
          title="No pools are on your account"
          body="If you own a swimming pool or spa in this area, the council's record of it would appear here: when it was last inspected, what was found, and when it is next due. If you have one and it is not showing, add it with the button above and the council will add it to your account. A pool also has to be registered on the NSW Swimming Pool Register, which is separate from anything the council does." />
      )}

      {rows.length > 0 && (
        <>
          <Lede>
            {expired > 0
              ? 'A certificate of compliance runs out, and the pool goes back onto the council’s inspection programme the day it does. Open the pool to see what was found last time and what has to happen next.'
              : unregistered > 0
                ? 'Open a pool to see when it is next due. One of these has no NSW Swimming Pool Register number recorded, and registering a pool is separate from having the barrier inspected.'
                : 'Open a pool to see every inspection, what was found, and when the barrier is next due to be looked at.'}
          </Lede>
          {rows.map((p) => {
            const t = tone(p);
            return (
              <Pressable key={p.id} onPress={() => navigation.navigate('MyPoolDetail', { id: p.id })}
                accessibilityRole="button"
                accessibilityLabel={`${p.address || p.poolNumber}, ${KIND[p.poolKind] || 'swimming pool'}, ${t.label}`}>
                <Card>
                  <View style={styles.head}>
                    <Text style={styles.name}>{p.address || p.poolNumber}</Text>
                    <StatusPill label={t.label} color={t.color} />
                  </View>
                  <Text style={styles.meta}>
                    {p.poolNumber}
                    {` · ${KIND[p.poolKind] || 'Swimming pool'}`}
                  </Text>
                  <View style={styles.rule} />
                  {p.certificateNumber ? (
                    <>
                      <Row label="Certificate" value={p.certificateNumber} />
                      <Row label={p.certificateCurrent ? 'Current until' : 'Ran out on'}
                        value={shortDate(p.certificateExpiresOn)} bad={!p.certificateCurrent} />
                    </>
                  ) : (
                    <Row label="Certificate"
                      value={p.exempt
                        ? 'None. The council has recorded an exemption for this pool.'
                        : 'The council has not issued one for this pool.'}
                      bad={!p.exempt} />
                  )}
                  {/* NEXT DUE, AND WHAT "NOT ON A CYCLE" MEANS. A blank here
                      would read as nothing owed, and the honest answer is that
                      the council does not inspect this kind on a cycle. */}
                  <Row label="Next due"
                    value={p.exempt
                      ? p.exemptionReviewOn
                        ? `The exemption is reviewed ${shortDate(p.exemptionReviewOn)}`
                        : 'Under exemption'
                      : p.nextDueOn
                        ? shortDate(p.nextDueOn)
                        : 'The council does not inspect this pool on a cycle'} />
                  <Row label="NSW Swimming Pool Register"
                    value={p.stateRegisterRef || 'No number recorded. Registering the pool is the owner’s own duty.'}
                    bad={!p.stateRegisterRef && p.status === 'active'} />
                  {p.openMatters > 0 && (
                    <Row label="Still to put right"
                      value={`${p.openMatters} thing${p.openMatters === 1 ? '' : 's'} the council asked for`} bad />
                  )}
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
