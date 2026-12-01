import React, { useCallback, useState } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '../components/icons';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, spacing, tint, type, makeStyles, fs } from '../theme';
import { Banner, Button, Loading } from '../components/ui';
import { Screen } from '../components/Screen';
import { portal } from '../api/portal';
import { Venue } from '../api/types';
import { amenityIcon, amenityLabel, money } from '../util/venue';
import type { AppScreenProps } from '../navigation/types';

export function VenueDetailScreen({ route, navigation }: AppScreenProps<'VenueDetail'>) {
  const styles = useStyles();
  const { id, name } = route.params;
  const [v, setV] = useState<Venue | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try { setError(null); setV(await portal.venue(id)); }
    catch (e: any) { setError(e?.message || 'Could not load this venue.'); }
  }, [id]);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  return (
    <Screen title={name || 'Venue'}
      footer={v ? <Button title="Book this venue" onPress={() => navigation.navigate('NewVenueBooking', { venueId: v.id, venueName: v.name })} /> : undefined}>
      <Banner kind="error">{error}</Banner>
      {!v && !error ? <Loading label="Loading…" /> : v ? (
        <>
          {v.heroImage ? <Image source={{ uri: v.heroImage }} style={styles.hero} resizeMode="cover" />
            : <View style={[styles.hero, styles.heroFallback]}><Ionicons name="business" size={44} color={colors.brandLight} /></View>}
          <Text style={styles.name}>{v.name}</Text>
          {!!v.locationText && <View style={styles.locRow}><Ionicons name="location" size={14} color={colors.brand} /><Text style={styles.loc}>{v.locationText}</Text></View>}

          <View style={styles.facts}>
            {v.capacity != null && <Fact icon="people-outline" label="Capacity" value={String(v.capacity)} />}
            {v.hourlyRate != null && <Fact icon="time-outline" label="Hourly" value={money(v.hourlyRate)} />}
            {v.dailyRate != null && v.dailyRate > 0 && <Fact icon="calendar-outline" label="Daily" value={money(v.dailyRate)} />}
            {v.bondAmount != null && v.bondAmount > 0 && <Fact icon="shield-outline" label="Bond" value={money(v.bondAmount)} />}
          </View>

          {!!(v.amenities || []).length && (
            <>
              <Text style={styles.section}>FACILITIES</Text>
              <View style={styles.amenGrid}>
                {v.amenities.map((a) => (
                  <View key={a} style={styles.amen}><Ionicons name={amenityIcon(a)} size={15} color={tint.blue.fg} /><Text style={styles.amenText}>{amenityLabel(a)}</Text></View>
                ))}
              </View>
            </>
          )}

          {!!v.description && <><Text style={styles.section}>ABOUT</Text><Text style={styles.body}>{v.description}</Text></>}
          {!!v.hireConditions && <><Text style={styles.section}>HIRE CONDITIONS</Text><Text style={styles.body}>{v.hireConditions}</Text></>}
          {/* How much notice the venue needs, said before a date is chosen. Which
              dates are actually bookable comes from the server in the booking
              wizard; this is the reason behind that answer, given up front. */}
          {Number(v.minNoticeDays) > 0 && (
            <View style={styles.top4}><Banner kind="info">This venue needs at least {v.minNoticeDays} day{Number(v.minNoticeDays) === 1 ? '' : 's'}’ notice, so the booking calendar only offers dates from then on.</Banner></View>
          )}
          {v.requiresApproval && <View style={styles.top4}><Banner kind="info">This venue’s bookings are confirmed by the council. You’ll be able to pay once it’s approved.</Banner></View>}
        </>
      ) : null}
    </Screen>
  );
}

function Fact({ icon, label, value }: { icon: keyof typeof Ionicons.glyphMap; label: string; value: string }) {
  const styles = useStyles();
  return (
    <View style={styles.fact}>
      <Ionicons name={icon} size={18} color={colors.brand} />
      <Text style={styles.factValue}>{value}</Text>
      <Text style={styles.factLabel}>{label}</Text>
    </View>
  );
}

const useStyles = makeStyles(() => ({
  hero: { width: '100%', height: 190, borderRadius: radius.md, backgroundColor: colors.brandDim },
  heroFallback: { alignItems: 'center', justifyContent: 'center' },
  name: { ...type.h2, color: colors.brand, marginTop: spacing(3) },
  locRow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 4 },
  loc: { color: colors.textDim, fontSize: fs(14) },
  facts: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: spacing(4) },
  fact: { alignItems: 'center', backgroundColor: colors.white, borderWidth: 1, borderColor: colors.line, borderRadius: radius.sm, paddingVertical: spacing(3), paddingHorizontal: spacing(4), minWidth: 84 },
  factValue: { ...type.h3, color: colors.text, marginTop: 4 },
  factLabel: { color: colors.textDim, fontSize: fs(11), marginTop: 1 },
  section: { ...type.label, color: colors.brand, letterSpacing: 0.6, marginTop: spacing(5), marginBottom: spacing(2) },
  amenGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  amen: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: tint.blue.bg, borderRadius: radius.pill, paddingHorizontal: 11, paddingVertical: 6 },
  amenText: { color: tint.blue.fg, fontSize: fs(12.5), fontWeight: '600' },
  body: { color: colors.text, fontSize: fs(14.5), lineHeight: 21 },
  /* moved from inline styles (Styling R3) */
  top4: { marginTop: spacing(4) },
}));
