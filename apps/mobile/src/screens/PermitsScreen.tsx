import React, { useCallback, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '../components/icons';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, shadow, spacing, tint, makeStyles, status, fs } from '../theme';
import { Banner, EmptyState, Loading } from '../components/ui';
import { PillButton, PillRow } from '../components/inputs';
import { Screen } from '../components/Screen';
import { portal } from '../api/portal';
import { prettyStatus, money } from '../util/format';
import type { AppScreenProps } from '../navigation/types';

const d = (v?: string | null) => v ? new Date(v).toLocaleDateString('en-AU', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';


// A function, not a table: it reads the live theme each time, so a council
// theme that arrives while the app is open recolours these pills too.
const STATUS = (): Record<string, { label: string; bg: string; fg: string }> => ({
  draft: { label: 'Draft', bg: status.final.bg, fg: status.final.fg },
  lodged: { label: 'Lodged', bg: status.draft.bg, fg: status.pending.fg },
  under_review: { label: 'Under review', bg: status.new.bg, fg: status.new.fg },
  approved: { label: 'Approved', bg: status.active.bg, fg: status.ok.fg },
  issued: { label: 'Issued', bg: status.issued.bg, fg: status.issued.fg },
  active: { label: 'Active', bg: status.issued.bg, fg: status.issued.fg },
  expired: { label: 'Expired', bg: colors.dangerBg, fg: status.refused.fg },
  refused: { label: 'Refused', bg: colors.dangerBg, fg: status.refused.fg },
  cancelled: { label: 'Cancelled', bg: status.final.bg, fg: status.final.fg },
});
/**
 * The pill for a permit.
 *
 * `isExpired` is worked out by the server (the expiry date has passed while the
 * permit is still recorded as active or issued) and was returned and never
 * read — so a permit that lapsed yesterday went on badging "Active", which is
 * the most misleading thing this card could possibly say. Expiry wins over the
 * stored status, because it is the fact that decides whether the permit is any
 * use to the person holding it.
 *
 * The fallback no longer prints the raw code: an unrecognised status reached
 * the resident spelled exactly as the database spells it.
 */
const pillFor = (s: string, isExpired?: boolean) =>
  isExpired ? STATUS().expired : (STATUS()[s] || { label: prettyStatus(s), bg: status.final.bg, fg: status.final.fg });

export function PermitsScreen({ navigation }: AppScreenProps<'Permits'>) {
  const styles = useStyles();
  const [items, setItems] = useState<any[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try { setError(null); setItems(await portal.permits()); }
    catch (e: any) { setError(e?.message || 'Could not load your permits.'); setItems([]); }
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const onRefresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };

  return (
    <Screen title="Permits" refreshing={refreshing} onRefresh={onRefresh}>
      <PillRow>
        <PillButton title="Apply for a permit" onPress={() => navigation.navigate('ApplyPermit')} />
      </PillRow>
      <Banner kind="error">{error}</Banner>
      {items === null ? (
        <Loading label="Loading your permits…" />
      ) : items.length === 0 ? (
        <EmptyState icon={<Ionicons name="document-text-outline" size={44} color={colors.brandLight} />}
          title="No permits yet"
          body="Apply for a council permit above. Your applications and permits will appear here." />
      ) : (
        items.map((p) => {
          const pill = pillFor(p.status, p.isExpired);
          return (
            <Pressable accessibilityRole="button" key={p.id} onPress={() => navigation.navigate('PermitDetail', { id: p.id, reference: p.permitNumber })} style={({ pressed }) => [styles.card, pressed && styles.pressed]}>
              <View style={styles.top}>
                <View style={styles.iconBox}><Ionicons name="document-text" size={22} color={tint.green.fg} /></View>
                <View style={styles.fill}>
                  <Text style={styles.reqNo}>{p.typeName}</Text>
                  <Text style={styles.subtitle} numberOfLines={2}>{p.location || p.description || p.category}</Text>
                </View>
                <View style={[styles.pill, { backgroundColor: pill.bg }]}><Text style={[styles.pillText, { color: pill.fg }]}>{pill.label}</Text></View>
              </View>
              <View style={styles.divider} />
              <View style={styles.metaRow}>
                <Text style={styles.meta}>{p.permitNumber}</Text>
                {p.lodgedDate && <Text style={styles.meta}>Lodged {d(p.lodgedDate)}</Text>}
                {/* Said as past tense once it has passed, so the line agrees
                    with the pill instead of quietly reading like a future date. */}
                {p.expiryDate && <Text style={[styles.meta, p.isExpired && styles.metaExpired]}>{p.isExpired ? 'Expired' : 'Expires'} {d(p.expiryDate)}</Text>}
                {/* The fee, and whether it is still waiting. The resident can
                    pay a permit fee in the app now, so "Fee $75.00" on its own
                    leaves the one question they came to this list with
                    unanswered — and it read identically on a permit they had
                    already paid. */}
                {Number(p.feeTotal) > 0 && (
                  Number(p.feeOutstanding) > 0
                    ? <Text style={[styles.meta, styles.metaDue]}>{money(p.feeOutstanding)} to pay</Text>
                    : <Text style={styles.meta}>Fee {money(p.feeTotal)} · paid</Text>
                )}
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
  reqNo: { fontSize: fs(16), fontWeight: '600', color: colors.text },
  subtitle: { color: colors.textDim, fontSize: fs(13), marginTop: 2 },
  pill: { borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 3, alignSelf: 'flex-start' },
  pillText: { fontSize: fs(11), fontWeight: '600' },
  divider: { height: 1, backgroundColor: colors.line, marginVertical: spacing(3) },
  metaRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  meta: { color: colors.textDim, fontSize: fs(12.5) },
  metaExpired: { color: status.refused.fg, fontWeight: '700' },
  /* Weight as well as colour, because the one thing a colour on its own cannot
     do is tell somebody who cannot see it apart from the lines beside it
     (WCAG 1.4.1). The words say it too: "to pay" rather than "Fee". */
  metaDue: { color: colors.brand, fontWeight: '700' },
  /* moved from inline styles (Styling R3) */
  pressed: { opacity: 0.94 },
  fill: { flex: 1 },
}));
