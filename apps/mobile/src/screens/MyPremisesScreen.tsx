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
import type { ResidentPremises } from '../api/types';
import type { AppScreenProps } from '../navigation/types';

/**
 * The premises this person is the proprietor of.
 *
 * ---- WHAT THIS SCREEN IS FOR ----------------------------------------------
 * A business that has been scored has a short window to ask the council to
 * review the score, and the window is measured in days. That makes it the most
 * time-critical thing in this app after a notice of intention, so the list
 * leads with the rating and with whether there is still time to ask about it.
 *
 * ---- WHY A RATING OF NOUGHT IS NEVER DRAWN AS EMPTY STARS ------------------
 * Nought stars is not "one out of five". It is NO GRADE, which is a different
 * statement: the premises did not reach the pass mark, it gets no certificate
 * at all rather than one saying it did badly, and the way to a certificate is
 * the next inspection. Five empty stars would read as a rating. The band's own
 * words are used instead.
 *
 * ---- WHAT IS DELIBERATELY NOT HERE ---------------------------------------
 * ANY OTHER BUSINESS'S RATING. Every read is scoped on the server to this
 * proprietor's own account. The list a council may publish is prepared on the
 * staff side and published by the council itself: a resident screen that showed
 * every premises in the area would be a public register wearing a login.
 *
 * THE OFFICER'S NAME, on the same reasoning as an order and a penalty notice.
 */

const KIND: Record<string, string> = {
  food_retail: 'Food premises',
  food_temporary: 'Temporary food stall',
  mobile_food: 'Mobile food vehicle',
  food_home: 'Home-based food business',
  skin_penetration: 'Skin penetration premises',
  hairdresser_beauty: 'Hairdresser or beauty salon',
  public_pool: 'Public pool or spa',
  cooling_tower: 'Cooling tower',
  mortuary: 'Mortuary',
  caravan_park: 'Caravan park',
  boarding_house: 'Boarding house',
  other: 'Regulated premises',
};

function tone(p: ResidentPremises): { label: string; color: string } {
  if (p.status === 'closed') return { label: 'Closed', color: colors.textDim };
  if (!p.inRatingScheme) return { label: 'Not rated', color: colors.textDim };
  if (p.stars === null || p.stars === undefined) return { label: 'Not yet rated', color: colors.textDim };
  if (Number(p.stars) === 0) return { label: p.ratingBand || 'No grade', color: colors.danger };
  if (Number(p.stars) === 5) return { label: p.ratingBand || 'Excellent', color: colors.success };
  return { label: p.ratingBand || `${p.stars} stars`, color: colors.success };
}

export function MyPremisesScreen({ navigation }: AppScreenProps<'MyPremises'>) {
  const styles = useStyles();
  const [rows, setRows] = useState<ResidentPremises[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try { setError(null); setRows(await portal.myPremises()); }
    catch (e: any) { setRows([]); setError(e?.message || 'Could not load your premises.'); }
  }, []);
  /* On focus rather than once. An inspection can happen, a rating can be
     replaced and a certificate can be issued while the app is open, and a
     screen that is right only on the first load is one that tells somebody they
     still have five days when the five days have gone. */
  useFocusEffect(useCallback(() => { load(); }, [load]));

  if (!rows) return <Screen title="My premises" scroll={false}><Loading label="Loading…" /></Screen>;

  const rated = rows.filter((r) => r.stars !== null && r.stars !== undefined).length;
  const noGrade = rows.filter((r) => Number(r.stars) === 0).length;

  return (
    <Screen title="My premises" refreshing={refreshing}
      onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }}>
      <Banner kind="error">{error}</Banner>
      {/* Applying from the app (16 November): the resident can start one here, and sees its progress below. */}
      <Button title="Register a business" onPress={() => navigation.navigate('ResidentApply', { kind: 'premises' })} />
      <MyApplications kinds={['premises']} />

      {rows.length === 0 && !error && (
        <EmptyState icon={<Ionicons name="storefront-outline" size={34} color={colors.textDim} />}
          title="No premises are on your account"
          body="If you run a food shop, a hairdresser, a skin penetration premises, a pool, a cooling tower, a caravan park or a boarding house in this area, the council's inspection record for it would appear here. If you do and it is not showing, register it with the button above and the council will add it to your account." />
      )}

      {rows.length > 0 && (
        <>
          <Lede>
            {noGrade > 0
              ? `${noGrade === 1 ? 'One of these has no grade' : `${noGrade} of these have no grade`}. Open it to see exactly what the officer found and what it cost, and to ask the council to look at the score again if you think it is wrong.`
              : rated > 0
                ? 'Open a premises to see every inspection, what was found, and what each finding cost in points. A certificate stays in the window until the next inspection: there is no expiry date on it.'
                : 'Open a premises to see when it is next due to be inspected and what the council has recorded about it.'}
          </Lede>
          {rows.map((p) => {
            const t = tone(p);
            return (
              <Pressable key={p.id} onPress={() => navigation.navigate('MyPremisesDetail', { id: p.id })}
                accessibilityRole="button"
                accessibilityLabel={`${p.tradingName}, ${KIND[p.premisesKind] || 'regulated premises'}, ${t.label}`}>
                <Card>
                  <View style={styles.head}>
                    <Text style={styles.name}>{p.tradingName}</Text>
                    <StatusPill label={t.label} color={t.color} />
                  </View>
                  <Text style={styles.meta}>
                    {p.premisesNumber}
                    {` · ${KIND[p.premisesKind] || 'Regulated premises'}`}
                    {p.address ? ` · ${p.address}` : ''}
                  </Text>
                  <View style={styles.rule} />
                  {p.inRatingScheme && p.stars !== null && p.stars !== undefined && (
                    <>
                      {/* THE STARS, AND ONLY WHERE THERE ARE SOME. A rating of
                          no grade is said in words above and not drawn here,
                          because an empty row of stars reads as a score. */}
                      {Number(p.stars) > 0 && (
                        <Row label="Rating" value={`${'★'.repeat(Number(p.stars))}  ${p.stars} stars`} />
                      )}
                      <Row label="Rated on" value={shortDate(p.ratedOn)} />
                      <Row label="Certificate"
                        value={p.certificateIssued ? 'Issued, and displayed until the next inspection'
                          : Number(p.stars) === 0 ? 'None, because the premises has no grade'
                          : 'Not issued yet'}
                        bad={Number(p.stars) === 0} />
                    </>
                  )}
                  {p.inRatingScheme && (p.stars === null || p.stars === undefined) && (
                    <Row label="Rating" value="None yet. One is given at the next inspection that produces a score." />
                  )}
                  {!p.inRatingScheme && (
                    <Row label="Rating" value="This kind of premises is inspected but not given a certificate." />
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
