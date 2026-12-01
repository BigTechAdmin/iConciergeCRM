import React, { useCallback, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { Ionicons } from '../components/icons';
import { colors, spacing, type, makeStyles, fs } from '../theme';
import { Screen } from '../components/Screen';
import { Banner, Button, Card, EmptyState, Lede, Loading, StatusPill } from '../components/ui';
import { portal } from '../api/portal';
import { shortDate } from '../util/format';
import type { ResidentComplaint } from '../api/types';
import type { AppScreenProps } from '../navigation/types';

/**
 * Complaints, compliments and suggestions (CRM-02).
 *
 * Its own option, not a request type: a service request asks the council to
 * DO something, and a complaint is about how it did or did not. Everything on
 * this screen is the signed-in resident's own; the server scopes every read to
 * their account and never sends another person's.
 */
export function ComplaintsScreen({ navigation }: AppScreenProps<'Complaints'>) {
  const styles = useStyles();
  const [rows, setRows] = useState<ResidentComplaint[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const load = useCallback(async () => {
    try { setError(null); setRows(await portal.myComplaints()); }
    catch (e: any) { setRows([]); setError(e?.message || 'Could not load your feedback.'); }
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  if (!rows) return <Screen title="Feedback and complaints" scroll={false}><Loading label="Loading…" /></Screen>;
  return (
    <Screen title="Feedback and complaints" refreshing={refreshing}
      onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }}>
      <Banner kind="error">{error}</Banner>
      <Lede>Tell the council about something that went wrong, something that went well, or an idea. To ask the council to fix something, use Service Requests instead.</Lede>
      <View style={styles.actions}>
        <Button title="Make a complaint" onPress={() => navigation.navigate('NewComplaint', { kind: 'complaint' })} />
        <Button title="Give a compliment" variant="ghost" onPress={() => navigation.navigate('NewComplaint', { kind: 'compliment' })} />
        <Button title="Make a suggestion" variant="ghost" onPress={() => navigation.navigate('NewComplaint', { kind: 'suggestion' })} />
      </View>
      {rows.length === 0 && !error && (
        <EmptyState icon={<Ionicons name="chatbubbles-outline" size={34} color={colors.textDim} />}
          title="Nothing sent yet" body="When you send the council a complaint, compliment or suggestion, you can follow it here." />
      )}
      {rows.map((r) => (
        <Pressable key={r.id} onPress={() => navigation.navigate('ComplaintDetail', { id: r.id })} accessibilityRole="button"
          accessibilityLabel={`${r.kindLabel} ${r.reference}, ${r.subject}, ${r.stageName}`}>
          <Card>
            <View style={styles.head}>
              <Text style={styles.name}>{r.subject}</Text>
              <StatusPill label={r.stageName} color={r.closedAt ? colors.success : colors.brandLight} />
            </View>
            <Text style={styles.meta}>{r.kindLabel} · {r.reference} · sent {shortDate(r.receivedAt)}</Text>
            {r.outcomeLabel ? <Text style={styles.meta}>Outcome: {r.outcomeLabel}</Text> : null}
          </Card>
        </Pressable>
      ))}
    </Screen>
  );
}

const useStyles = makeStyles(() => ({
  actions: { gap: spacing(2), marginBottom: spacing(3) },
  head: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: spacing(2) },
  name: { ...(type.h3 as any), color: colors.text, flexShrink: 1 },
  meta: { color: colors.textDim, fontSize: fs(12.5), lineHeight: 18, marginTop: 2 },
}));
