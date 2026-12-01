import React, { useCallback, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '../components/icons';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, shadow, spacing, tint, type, makeStyles, fs } from '../theme';
import { Banner, EmptyState, Loading } from '../components/ui';
import { Screen } from '../components/Screen';
import { portal } from '../api/portal';
import { ScreenListItem } from '../api/types';
import type { AppScreenProps } from '../navigation/types';

/**
 * Lists every PUBLISHED metadata-driven form the council has built in the Form
 * Builder, and opens any of them in the dynamic renderer. This is why a form an
 * admin publishes "just appears" — no app rebuild, no per-form wiring. (A full
 * navigation designer, Phase 5, will let admins place these anywhere in the app.)
 */
export function FormsListScreen({ navigation }: AppScreenProps<'FormsList'>) {
  const styles = useStyles();
  const [items, setItems] = useState<ScreenListItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try { setError(null); setItems(await portal.screens()); }
    catch (e: any) { setError(e?.message || 'Could not load the council forms.'); setItems([]); }
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const onRefresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };

  return (
    <Screen title="Council Forms" refreshing={refreshing} onRefresh={onRefresh}>
      <Banner kind="error">{error}</Banner>
      {items === null ? (
        <Loading label="Loading forms…" />
      ) : items.length === 0 ? (
        <EmptyState
          icon={<Ionicons name="document-text-outline" size={44} color={colors.brandLight} />}
          title="No forms published yet"
          body="Forms your council publishes in the Form Builder will appear here automatically."
        />
      ) : (
        items.map((s) => (
          <Pressable accessibilityRole="button" key={s.key} onPress={() => navigation.navigate('DynamicScreen', { key: s.key, title: s.name })} style={({ pressed }) => [styles.card, pressed && styles.pressed]}>
            <View style={styles.iconBox}><Ionicons name="document-text" size={22} color={tint.teal.fg} /></View>
            <View style={styles.fill}>
              <Text style={styles.name}>{s.name}</Text>
              <Text style={styles.sub}>Tap to open · v{s.version}</Text>
            </View>
            <Ionicons name="chevron-forward" size={20} color={colors.textDim} />
          </Pressable>
        ))
      )}
    </Screen>
  );
}

const useStyles = makeStyles(() => ({
  card: { flexDirection: 'row', alignItems: 'center', gap: 14, backgroundColor: colors.card, borderRadius: radius.md, padding: spacing(4), marginBottom: spacing(3), ...shadow.card },
  iconBox: { width: 46, height: 46, borderRadius: radius.md, backgroundColor: tint.teal.bg, alignItems: 'center', justifyContent: 'center' },
  name: { ...type.h3, color: colors.text },
  sub: { color: colors.textDim, fontSize: fs(13), marginTop: 2 },
  /* moved from inline styles (Styling R3) */
  pressed: { opacity: 0.9 },
  fill: { flex: 1 },
}));
