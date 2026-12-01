import React, { useCallback, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '../components/icons';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, shadow, spacing, tint, type, makeStyles } from '../theme';
import { Banner, EmptyState, Lede, Loading, StatusPill } from '../components/ui';
import { Screen } from '../components/Screen';
import { PillButton, PillRow } from '../components/inputs';
import { portal } from '../api/portal';
import { shortDate } from '../util/format';
import type { AppScreenProps } from '../navigation/types';

/** Public list of consultations the resident can browse and take part in. */
export function ConsultationsScreen({ navigation }: AppScreenProps<'Consultations'>) {
  const styles = useStyles();
  const [items, setItems] = useState<any[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try { setError(null); setItems(await portal.consultations()); }
    catch (e: any) { setError(e?.message || 'Could not load consultations.'); setItems([]); }
  }, []);
  useFocusEffect(useCallback(() => { setItems(null); load(); }, [load]));
  const onRefresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };

  const statusColor = (p: any) => p.status === 'archived' ? colors.textDim : p.closed ? colors.warn : colors.success;
  const statusLabel = (p: any) => p.status === 'archived' ? 'CLOSED' : p.closed ? 'CLOSED' : 'OPEN';

  return (
    <Screen title="Community Consultations" refreshing={refreshing} onRefresh={onRefresh}>
      {/* This screen is only reachable once signed in, so telling the reader
          sign-in is "only needed when you want to take part" answered a
          question they had already dealt with — and quietly suggested they
          might not be signed in when they are. */}
      <Lede>Browse the consultations your council has open and have your say: take a survey, or leave a comment on the ones that matter to you.</Lede>
      {/* 21c: speaking at a council meeting, volunteering and plaque nominations. */}
      <PillRow>
        <PillButton title="Speak at a meeting" onPress={() => navigation.navigate('SpeakAtMeeting')} />
        <PillButton title="Get involved" onPress={() => navigation.navigate('GetInvolved')} />
        <PillButton title="Community grants" onPress={() => navigation.navigate('CommunityGrants')} />
        <PillButton title="Surveys" onPress={() => navigation.navigate('Surveys')} />
      </PillRow>
      <Banner kind="error">{error}</Banner>
      {items === null ? (
        <Loading label="Loading consultations…" />
      ) : items.length === 0 ? (
        <EmptyState icon={<Ionicons name="chatbubbles-outline" size={44} color={colors.brandLight} />} title="No consultations yet" body="Check back soon — new consultations appear here." />
      ) : (
        items.map((p) => (
          <Pressable accessibilityRole="button" key={p.id} onPress={() => navigation.navigate('ConsultationDetail', { id: p.id, title: p.title })}
            style={({ pressed }) => [styles.card, pressed && styles.pressed]}>
            <View style={styles.rowCentredGap}>
              <View style={[styles.iconBox, styles.purpleBg]}>
                <Ionicons name="megaphone-outline" size={22} color={tint.purple.fg} />
              </View>
              <View style={styles.fill}>
                <Text style={styles.title}>{p.title}</Text>
                {!!p.category && <Text style={styles.meta}>{p.category}</Text>}
              </View>
              <StatusPill label={statusLabel(p)} color={statusColor(p)} />
            </View>
            {!!p.summary && <Text style={styles.summary} numberOfLines={3}>{p.summary}</Text>}
            <View style={styles.footer}>
              <Text style={styles.foot}>{p.stage || ''}</Text>
              <Text style={styles.foot}>{p.closesAt ? `Closes ${shortDate(p.closesAt)}` : ''}</Text>
            </View>
          </Pressable>
        ))
      )}
    </Screen>
  );
}

const useStyles = makeStyles(() => ({
  card: { backgroundColor: colors.card, borderRadius: radius.md, padding: spacing(4), marginBottom: spacing(3), ...shadow.card },
  iconBox: { width: 44, height: 44, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center' },
  title: { ...type.h3, color: colors.text },
  meta: { ...type.small, color: colors.textDim, marginTop: 2 },
  summary: { ...type.body, color: colors.text, marginTop: spacing(3), lineHeight: 20 },
  footer: { flexDirection: 'row', justifyContent: 'space-between', marginTop: spacing(3) },
  foot: { ...type.small, color: colors.textDim },
  /* moved from inline styles (Styling R3) */
  pressed: { opacity: 0.92 },
  rowCentredGap: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  purpleBg: { backgroundColor: tint.purple.bg },
  fill: { flex: 1 },
}));
