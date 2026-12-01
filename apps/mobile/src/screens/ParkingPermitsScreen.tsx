import React, { useCallback, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '../components/icons';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, shadow, spacing, tint, makeStyles, status, fs } from '../theme';
import { Banner, EmptyState, Lede, Loading } from '../components/ui';
import { PillButton, PillRow } from '../components/inputs';
import { Screen } from '../components/Screen';
import { portal } from '../api/portal';
import type { ResidentParkingPermit } from '../api/types';
import { money, prettyStatus } from '../util/format';
import type { AppScreenProps } from '../navigation/types';

/* =============================================================================
 * THE RESIDENT'S PARKING PERMITS.
 *
 * =============================================================================
 * WHAT A RESIDENT IS SHOWN, AND WHAT THEY ARE NOT
 * =============================================================================
 * Everything here belongs to the signed-in resident. Every call behind this
 * screen is scoped on the server to their own customer_id and, where a property
 * is named, to a property on their own account — the app never sends a customer
 * id and the server would not read one if it did.
 *
 * THERE IS NOTHING TO PRINT, and the card says so rather than leaving somebody
 * looking for a button. The permit is a row a parking officer's check reads; a
 * screenshot of this screen is not a permit and could not be made into one,
 * which is why the code that VALIDATES a permit is not on it. The code that
 * IDENTIFIES it is, because that is the number a resident reads down the phone
 * and the number that goes on an infringement.
 * ===========================================================================*/

const d = (v?: string | null) => (v
  ? new Date(v.length === 10 ? `${v}T00:00:00` : v).toLocaleDateString('en-AU', { day: '2-digit', month: 'short', year: 'numeric' })
  : '—');

// A function, not a table: it reads the live theme each time, so a council
// theme that arrives while the app is open recolours these pills too.
const STATUS = (): Record<string, { label: string; bg: string; fg: string }> => ({
  draft: { label: 'Draft', bg: status.final.bg, fg: status.final.fg },
  lodged: { label: 'With the council', bg: status.draft.bg, fg: status.pending.fg },
  under_review: { label: 'Being assessed', bg: status.new.bg, fg: status.new.fg },
  approved: { label: 'Approved', bg: status.active.bg, fg: status.ok.fg },
  issued: { label: 'Current', bg: status.issued.bg, fg: status.issued.fg },
  active: { label: 'Current', bg: status.issued.bg, fg: status.issued.fg },
  expired: { label: 'Expired', bg: colors.dangerBg, fg: status.refused.fg },
  refused: { label: 'Not issued', bg: colors.dangerBg, fg: status.refused.fg },
  cancelled: { label: 'Cancelled', bg: status.final.bg, fg: status.final.fg },
});

/* SUSPENDED WINS OVER EVERY OTHER WORD, and so does an expiry that has passed.
   A permit suspended this morning is still recorded as active, and a card that
   badged it "Current" would be telling the holder the one thing that would get
   them a ticket. */
export function parkingPill(p: ResidentParkingPermit) {
  if (p.suspendedAt) return { label: 'Suspended', bg: colors.dangerBg, fg: status.refused.fg };
  if (!p.enforceable && (p.status === 'active' || p.status === 'issued')) return STATUS().expired;
  return STATUS()[p.status] || { label: prettyStatus(p.status), bg: status.final.bg, fg: status.final.fg };
}

export function ParkingPermitsScreen({ navigation }: AppScreenProps<'ParkingPermits'>) {
  const styles = useStyles();
  const [items, setItems] = useState<ResidentParkingPermit[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try { setError(null); setItems(await portal.parkingPermits()); }
    catch (e: any) { setError(e?.message || 'Could not load your parking permits.'); setItems([]); }
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const onRefresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };

  return (
    <Screen title="Parking permits" refreshing={refreshing} onRefresh={onRefresh}>
      <PillRow>
        <PillButton title="Apply for a parking permit" onPress={() => navigation.navigate('ApplyParking')} />
      </PillRow>
      <Banner kind="error">{error}</Banner>
      {items === null ? (
        <Loading label="Loading your parking permits…" />
      ) : items.length === 0 ? (
        <>
          <Lede>
            A parking permit lets you park in a permit area near your home. The council checks its own records
            first, so in most cases you will not be asked to upload anything at all.
          </Lede>
          <EmptyState
            icon={<Ionicons name="car-outline" size={44} color={colors.brandLight} />}
            title="No parking permits yet"
            body="Apply above. The council will tell you straight away whether your address is in a permit area, what it would cost, and what it needs from you."
          />
        </>
      ) : (
        items.map((p) => {
          const pill = parkingPill(p);
          const current = (p.vehicles || []).filter((v) => !v.validTo);
          const owing = Number(p.feeTotal || 0) - Number(p.paid || 0);
          return (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${p.typeName} ${p.displayCode}, ${pill.label}`}
              key={p.id}
              onPress={() => navigation.navigate('ParkingPermit', { id: p.id, reference: p.permitNumber })}
              style={({ pressed }) => [styles.card, pressed && styles.pressed]}
            >
              <View style={styles.top}>
                <View style={styles.iconBox}><Ionicons name="car" size={22} color={tint.green.fg} /></View>
                <View style={styles.fill}>
                  <Text style={styles.title}>{p.typeName}</Text>
                  <Text style={styles.subtitle} numberOfLines={2}>{p.areaName || p.address || ''}</Text>
                </View>
                <View style={[styles.pill, { backgroundColor: pill.bg }]}>
                  <Text style={[styles.pillText, { color: pill.fg }]}>{pill.label}</Text>
                </View>
              </View>

              {/* THE PERMIT CODE, large, because it is the thing a resident is
                  asked for on the telephone and the thing the council quotes
                  back at them. It identifies the permit and proves nothing. */}
              <View style={styles.codeRow}>
                <Text style={styles.code}>{p.displayCode}</Text>
                {current.length > 0 && <Text style={styles.plate}>{current.map((v) => v.plate).join('  ')}</Text>}
              </View>

              <View style={styles.divider} />
              {/* WHAT TO DO NEXT, composed by the server from the whole state
                  rather than left for the resident to work out from four
                  separate fields. A card that says "pending" is a phone call. */}
              <Text style={styles.next}>{p.next}</Text>
              <View style={styles.metaRow}>
                <Text style={styles.meta}>{p.permitNumber}</Text>
                {p.expiryDate
                  ? <Text style={styles.meta}>{p.enforceable ? 'Current to' : 'Expired'} {d(p.expiryDate)}</Text>
                  : <Text style={styles.meta}>Not started yet</Text>}
                {p.visitor ? <Text style={styles.meta}>{p.visitor.remaining} of {p.visitor.passes} visitor days left</Text> : null}
                {owing > 0.005 ? <Text style={[styles.meta, styles.metaDue]}>{money(owing)} to pay</Text> : null}
              </View>
            </Pressable>
          );
        })
      )}
    </Screen>
  );
}

const useStyles = makeStyles(() => ({
  card: { backgroundColor: colors.card, borderRadius: radius.md, padding: spacing(4), marginBottom: spacing(3), ...shadow.card },
  top: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  iconBox: { width: 44, height: 44, borderRadius: 10, backgroundColor: tint.green.bg, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: fs(16), fontWeight: '600', color: colors.text },
  subtitle: { color: colors.textDim, fontSize: fs(13), marginTop: 2 },
  pill: { borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 3, alignSelf: 'flex-start' },
  pillText: { fontSize: fs(11), fontWeight: '600' },
  codeRow: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', marginTop: spacing(3), gap: 10, flexWrap: 'wrap' },
  code: { fontSize: fs(22), fontWeight: '800', letterSpacing: 1, color: colors.text },
  plate: { fontSize: fs(16), fontWeight: '700', letterSpacing: 1, color: colors.brand },
  divider: { height: 1, backgroundColor: colors.line, marginVertical: spacing(3) },
  next: { color: colors.text, fontSize: fs(13.5), lineHeight: 20, marginBottom: spacing(2) },
  metaRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  meta: { color: colors.textDim, fontSize: fs(12.5) },
  /* Weight as well as colour: a colour on its own cannot tell somebody who
     cannot see it apart from the lines beside it (WCAG 1.4.1), and the words
     carry it too. */
  metaDue: { color: colors.brand, fontWeight: '700' },
  /* moved from inline styles (Styling R3) */
  pressed: { opacity: 0.94 },
  fill: { flex: 1 },
}));
