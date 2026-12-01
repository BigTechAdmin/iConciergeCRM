import React, { useCallback, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '../components/icons';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, spacing, type, makeStyles, fs } from '../theme';
import { Banner, Button, Card, Loading } from '../components/ui';
import { Screen } from '../components/Screen';
import { NextCollections } from '../components/BinDays';
import { portal } from '../api/portal';
import { PortalProperty } from '../api/types';
import { money } from '../util/format';
import { useAuth } from '../auth/AuthContext';
import type { AppScreenProps } from '../navigation/types';

/** 23 February 2026, from 2026-02-23, without the phone's timezone moving the day. */
function cleanupDate(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  return `${d} ${months[(m || 1) - 1]} ${y}`;
}

export function PropertyDetailScreen({ route, navigation }: AppScreenProps<'PropertyDetail'>) {
  const styles = useStyles();
  const { id, address } = route.params;
  const { isModuleOn } = useAuth();
  const [p, setP] = useState<PortalProperty | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setError(null);
      setP(await portal.property(id));
    } catch (e: any) {
      setError(e?.message || 'Could not load this property.');
    }
  }, [id]);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  const hasRounds = (p?.nextCollections?.length ?? 0) > 0;

  const rows: { label: string; value?: string | null; icon: keyof typeof Ionicons.glyphMap }[] = [
    { label: 'Property number', value: p?.propertyNumber, icon: 'pricetag-outline' },
    { label: 'Title (Lot / DP)', value: p?.title, icon: 'document-text-outline' },
    { label: 'Zoning', value: p?.zoning, icon: 'map-outline' },
    /* Only where the council has no rounds set up. Where it has, the real bin
       days are a card of their own below, and repeating a free-text "Tuesday"
       next to a calendar that knows better is how a resident ends up with two
       answers and no idea which one to believe. */
    ...(hasRounds ? [] : [
      { label: 'Bin collection day', value: p?.binCollectionDay, icon: 'trash-outline' as const },
      { label: 'Collection zone', value: p?.collectionZone, icon: 'navigate-outline' as const },
    ]),
    { label: 'Your role', value: p?.residentialStatus || p?.role, icon: 'person-outline' },
  ];

  return (
    <Screen title="Property">
      <Banner kind="error">{error}</Banner>
      {!p && !error ? (
        <Loading label="Loading…" />
      ) : (
        <>
          <Card>
            <View style={styles.head}>
              <Ionicons name="home" size={22} color={colors.brand} />
              <Text style={styles.addr}>{p?.address || address}</Text>
            </View>
          </Card>

          <Card style={styles.top3}>
            {rows.filter((r) => !!r.value).map((r, i, arr) => (
              <View key={r.label} style={[styles.row, i < arr.length - 1 && styles.rowBorder]}>
                <Ionicons name={r.icon} size={18} color={colors.brand} style={styles.hspacerPx28} />
                <Text style={styles.rowLabel}>{r.label}</Text>
                <Text style={styles.rowValue} numberOfLines={2}>{r.value}</Text>
              </View>
            ))}
          </Card>

          {/* ================= WHICH BIN GOES OUT, AND WHEN ================
              A card rather than a row, because it is several answers (one per
              bin) and because it is the thing this screen is most often opened
              for. "See the full calendar" goes to the published window, which
              is where Christmas and Anzac Day live. */}
          {hasRounds && (
            <Card style={styles.top3}>
              <Text style={styles.cardTitle}>My bin days</Text>
              {!!p?.collectionZoneName && (
                <Text style={styles.cardSub}>
                  {p.collectionZoneName}{p?.serviceTypeName ? ` · ${p.serviceTypeName}` : ''}
                </Text>
              )}
              <NextCollections items={p?.nextCollections} />
              <Button
                title="See the full calendar"
                variant="ghost"
                style={styles.top3}
                onPress={() => navigation.navigate('BinCalendar', { id, address: p?.address || address })}
              />
            </Card>
          )}

          {/* ================= SCHEDULED CLEAN-UPS (build 36) ================
              The council's kerbside clean-up dates for this property, as the
              council set them. Only this resident's own property is ever read. */}
          {(p?.cleanupDates?.length ?? 0) > 0 && (
            <Card style={styles.top3}>
              <Text style={styles.cardTitle}>Scheduled clean-ups</Text>
              <Text style={styles.cardSub}>The scheduled clean-up dates for this property are:</Text>
              {p!.cleanupDates!.map((d) => (
                <View key={d} style={styles.row}>
                  <Ionicons name="calendar-outline" size={18} color={colors.brand} style={styles.hspacerPx28} />
                  <Text style={styles.rowLabel}>{cleanupDate(d)}</Text>
                </View>
              ))}
            </Card>
          )}

          {/* The whole rates card goes with the module. Every endpoint behind these
              two buttons is refused when the council has My Rates switched off, so
              showing a balance and a Pay button there would be two shortcuts to an
              error message and a figure nobody is meant to be looking at. */}
          {isModuleOn('rates') && (
            <Card style={styles.top3}>
              {/* The balance is withheld from anybody who is not a ratepayer on
                  this property (a tenant must not be shown the owner's
                  outstanding rates), and it arrives as null when it is. `money`
                  treats null as zero, so drawn unguarded this said a confident
                  "$0.00" for a figure that may be thousands of dollars and is
                  not the reader's business either way. Absent the number, the
                  row says nothing at all, which is the truth. My Properties
                  already guards it the same way. */}
              {p?.ratesBalance != null && (
                <>
                  <Text style={styles.ratesLabel}>Rates balance</Text>
                  <Text style={styles.ratesValue}>{money(p.ratesBalance)}</Text>
                </>
              )}
              <Button
                title="Pay my rates"
                style={styles.top3}
                onPress={() => navigation.navigate('PayRates', { propertyId: id })}
              />
              <Button
                title="Payment history"
                variant="ghost"
                style={styles.top2}
                onPress={() => navigation.navigate('RatesHistory')}
              />
            </Card>
          )}

          {/* Goes with its module, for the same reason the rates card above
              does: a council with Service Requests switched off has no
              lodgement screen for this to open and every endpoint behind it
              refuses. It was the one button on this screen still drawn
              unconditionally. */}
          {isModuleOn('service_requests') && (
            <Button
              title="Report an issue at this property"
              variant="ghost"
              style={styles.top3}
              onPress={() => navigation.navigate('NewServiceRequest', { propertyId: id })}
            />
          )}
        </>
      )}
    </Screen>
  );
}

const useStyles = makeStyles(() => ({
  head: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  addr: { flex: 1, ...type.h3, color: colors.text },
  row: { flexDirection: 'row', alignItems: 'center', paddingVertical: 12 },
  rowBorder: { borderBottomWidth: 1, borderBottomColor: colors.line },
  rowLabel: { flex: 1, color: colors.textDim, fontSize: fs(13) },
  rowValue: { flex: 1.3, textAlign: 'right', color: colors.text, fontWeight: '600', fontSize: fs(13) },
  cardTitle: { color: colors.text, fontSize: fs(13), fontWeight: '800', marginBottom: 2 },
  cardSub: { color: colors.textDim, fontSize: fs(12.5), marginBottom: 6 },
  ratesLabel: { color: colors.textDim, fontSize: fs(12) },
  ratesValue: { ...type.h1, color: colors.text, marginTop: 2 },
  /* moved from inline styles (Styling R3) */
  top3: { marginTop: spacing(3) },
  hspacerPx28: { width: 28 },
  top2: { marginTop: spacing(2) },
}));
