import React, { useCallback, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, spacing, type, makeStyles, fs } from '../theme';
import { Screen } from '../components/Screen';
import { Banner, Loading } from '../components/ui';
import { portal } from '../api/portal';
import type { AppScreenProps } from '../navigation/types';
import { money } from '../util/format';


const dt = (v: string) => v ? new Date(v).toLocaleString('en-AU', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';

/**
 * Venue booking Fees — the itemised cost breakdown for a booking (hire fee,
 * supervision, application fee, insurance, bond, any card surcharge, GST and the
 * total), scoped to the resident's own booking.
 */
export function VenueFeesScreen({ route }: AppScreenProps<'VenueFees'>) {
  const styles = useStyles();
  const { id, reference } = route.params;
  const [d, setD] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try { setError(null); setD(await portal.venueBookingFees(id)); }
    catch (e: any) { setError(e?.message || 'Could not load the fees.'); }
  }, [id]);
  // useFocusEffect, not useEffect: this screen sits in the back stack while the
  // resident goes off and pays, or while the council amends the booking. With a
  // plain effect it kept showing the balance it was opened with — so somebody
  // who had just paid came back to a screen still saying they owed the money.
  useFocusEffect(useCallback(() => { load(); }, [load]));

  return (
    <Screen title={`Fees · ${reference || ''}`.trim()} scroll>
      <Banner kind="error">{error}</Banner>
      {!d && !error ? <Loading label="Loading fees…" /> : d ? (
        <>
          <Text style={styles.venue}>{d.venue}</Text>
          <Text style={styles.when}>{dt(d.startAt)} → {dt(d.endAt)}</Text>
          {!!d.feeCategoryName && <Text style={styles.cat}>{d.feeCategoryName}</Text>}

          <View style={styles.table}>
            <View style={[styles.row, styles.headRow]}>
              <Text style={[styles.cItem, styles.hCell]}>Item</Text>
              <Text style={[styles.cQty, styles.hCell]}>Qty</Text>
              <Text style={[styles.cAmt, styles.hCell]}>Amount</Text>
              <Text style={[styles.cGst, styles.hCell]}>GST</Text>
            </View>
            {(d.lines || []).map((l: any, i: number) => (
              <View key={i} style={styles.row}>
                <Text style={styles.cItem}>{l.label}</Text>
                <Text style={styles.cQty}>{l.qty}</Text>
                <Text style={styles.cAmt}>{money(l.amount)}</Text>
                <Text style={styles.cGst}>{l.gstApplies === false ? '—' : money(l.gst)}</Text>
              </View>
            ))}
            <View style={[styles.row, styles.totalRow]}>
              <Text style={[styles.cItem, styles.total]}>Total fee</Text>
              <Text style={styles.cQty} />
              <Text style={[styles.cAmt, styles.total]}>{money(d.grandTotal)}</Text>
              <Text style={[styles.cGst, styles.total]}>{money(d.totalGst)}</Text>
            </View>
          </View>

          {/* "Total fee" is the whole cost of the hire and INCLUDES the refundable
              bond; the invoice deliberately does not, because a bond is held rather
              than charged. Shown as one number the two read as a contradiction —
              "total $781.35" beside a Pay button for $281.35 — so the bond and the
              amount actually payable are labelled apart. The server sends both for
              exactly this reason and this screen was dropping them on the floor. */}
          {Number(d.bondAmount) > 0 && (
            <Text style={styles.note}>
              Includes a refundable bond of {money(d.bondAmount)}{d.bondStatus === 'held' ? ', currently held' : ''} — returned after your event, not charged as a fee.
            </Text>
          )}
          {d.outstanding != null && (
            <View style={styles.payable}>
              <Text style={styles.payableLabel}>{Number(d.outstanding) > 0.005 ? 'Payable now' : 'Nothing to pay'}</Text>
              <Text style={styles.payableVal}>{money(d.outstanding)}</Text>
            </View>
          )}

          {/* The whole series added up (crm-2026-11-05d): the table above is
              this one date; these are every date's hours and fees together. */}
          {!!d.series && (
            <View style={styles.table}>
              <View style={[styles.row, styles.headRow]}>
                <Text style={[styles.cItem, styles.hCell]}>Whole series ({d.series.count} dates)</Text>
                <Text style={[styles.cQty, styles.hCell]}>Qty</Text>
                <Text style={[styles.cAmt, styles.hCell]}>Amount</Text>
                <Text style={[styles.cGst, styles.hCell]}>GST</Text>
              </View>
              {(d.series.lines || []).map((l: any, i: number) => (
                <View key={i} style={styles.row}>
                  <Text style={styles.cItem}>{l.label}</Text>
                  <Text style={styles.cQty}>{l.qty}</Text>
                  <Text style={styles.cAmt}>{money(l.amount)}</Text>
                  <Text style={styles.cGst}>{l.gstApplies === false ? '—' : money(l.gst)}</Text>
                </View>
              ))}
              <View style={[styles.row, styles.totalRow]}>
                <Text style={[styles.cItem, styles.total]}>Series total</Text>
                <Text style={styles.cQty} />
                <Text style={[styles.cAmt, styles.total]}>{money(d.series.grandTotal)}</Text>
                <Text style={[styles.cGst, styles.total]}>{money(d.series.totalGst)}</Text>
              </View>
              <View style={[styles.row, styles.ruled]}>
                <Text style={styles.cItem}>Still to pay for the series</Text>
                <Text style={[styles.cAmt, styles.total, styles.hspacerPx120]}>{money(d.series.outstanding)}</Text>
              </View>
            </View>
          )}

          {d.cardSurchargePct != null && Number(d.cardSurchargePct) > 0 && (
            <Text style={styles.note}>Please note a {d.cardSurchargePct}% credit card surcharge applies to all transactions made by a credit card.</Text>
          )}
        </>
      ) : null}
    </Screen>
  );
}

const useStyles = makeStyles(() => ({
  venue: { ...(type.h3 as any), color: colors.brand },
  when: { color: colors.textDim, fontSize: fs(13), marginTop: 3 },
  cat: { color: colors.textDim, fontSize: fs(12.5), marginTop: 2 },
  table: { marginTop: spacing(4), borderWidth: 1, borderColor: colors.line, borderRadius: radius.sm, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', paddingVertical: 9, paddingHorizontal: 10, borderBottomWidth: 1, borderBottomColor: colors.line },
  headRow: { backgroundColor: colors.bg },
  hCell: { fontSize: fs(11), fontWeight: '700', color: colors.textDim, textTransform: 'uppercase', letterSpacing: 0.3 },
  totalRow: { backgroundColor: colors.tableStripe, borderBottomWidth: 0 },
  cItem: { flex: 1, fontSize: fs(13), color: colors.text, paddingRight: 6 },
  cQty: { width: 42, fontSize: fs(12.5), color: colors.textDim, textAlign: 'right' },
  cAmt: { width: 78, fontSize: fs(13), color: colors.text, textAlign: 'right' },
  cGst: { width: 62, fontSize: fs(12.5), color: colors.textDim, textAlign: 'right' },
  total: { fontWeight: '800', color: colors.brand },
  note: { marginTop: spacing(3), color: colors.textDim, fontSize: fs(12), lineHeight: 18 },
  payable: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: spacing(3), borderWidth: 1, borderColor: colors.line, borderRadius: radius.sm, paddingHorizontal: spacing(3), paddingVertical: spacing(3), backgroundColor: colors.white },
  payableLabel: { color: colors.text, fontWeight: '700', fontSize: fs(13.5) },
  payableVal: { color: colors.brand, fontWeight: '800', fontSize: fs(16) },
  /* moved from inline styles (Styling R3) */
  ruled: { borderBottomWidth: 0 },
  hspacerPx120: { width: 120 },
}));
