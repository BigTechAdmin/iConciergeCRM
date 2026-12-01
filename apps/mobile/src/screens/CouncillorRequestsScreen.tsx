import React, { useCallback, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '../components/icons';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, shadow, spacing, statusPill, tint, makeStyles, fs } from '../theme';
import { Banner, EmptyState, Loading } from '../components/ui';
import { PillButton, PillRow } from '../components/inputs';
import { Screen } from '../components/Screen';
import { portal } from '../api/portal';
import { shortDate } from '../util/format';
import type { ServiceRequest } from '../api/types';
import type { AppScreenProps } from '../navigation/types';

/**
 * A councillor's own requests to the organisation.
 *
 * Structurally these are service requests — same table, same workflow, same SLA
 * clock — separated only by the request TYPE's kind. That is why this screen
 * looks and behaves like the resident one: a councillor gets the whole request
 * machinery (status history, comments, due dates) rather than a parallel
 * half-implementation, and staff work both in the same queue.
 *
 * The section is only reachable by an elected member. The app hides it from
 * everyone else, and every endpoint behind it refuses a non-councillor — the
 * hiding is a convenience, not the access control.
 */
export function CouncillorRequestsScreen({ navigation }: AppScreenProps<'CouncillorRequests'>) {
  const styles = useStyles();
  const [tab, setTab] = useState<'live' | 'drafts'>('live');
  const [items, setItems] = useState<ServiceRequest[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try {
      setError(null);
      setItems(await portal.councillorRequests(tab === 'drafts' ? 'drafts' : undefined));
    } catch (e: any) {
      setError(e?.message || 'Could not load your councillor requests.');
      setItems([]);
    }
  }, [tab]);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const onRefresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };

  return (
    <Screen title="Councillor Requests" refreshing={refreshing} onRefresh={onRefresh}>
      <PillRow style={styles.bottom3}>
        <PillButton title="New request" onPress={() => navigation.navigate('NewCouncillorRequest', {})} />
      </PillRow>

      {/* Which of the two lists is on show was a background colour and nothing
          else (WCAG 1.4.1), and React Native Web 0.19 maps no part of
          accessibilityState, so the accessibility tree said nothing either
          (WCAG 4.1.2). A tab list is the honest shape of this control. */}
      <View style={styles.tabs} accessibilityRole="tablist" accessibilityLabel="Which requests to show">
        {(['live', 'drafts'] as const).map((t) => (
          <Pressable accessibilityRole="tab" key={t} onPress={() => { setItems(null); setTab(t); }}
            accessibilityLabel={t === 'live' ? 'Submitted' : 'Drafts'}
            accessibilityState={{ selected: tab === t }}
            aria-selected={tab === t}
            tabIndex={0}
            style={[styles.tab, tab === t && styles.tabOn]}>
            <Text style={[styles.tabText, tab === t && styles.tabTextOn]}>{t === 'live' ? 'Submitted' : 'Drafts'}</Text>
          </Pressable>
        ))}
      </View>

      <Banner kind="error">{error}</Banner>

      {items === null ? (
        <Loading label="Loading your requests…" />
      ) : items.length === 0 ? (
        <EmptyState
          icon={<Ionicons name="library-outline" size={44} color={colors.brandLight} />}
          title={tab === 'drafts' ? 'No saved drafts' : 'No requests yet'}
          body={tab === 'drafts'
            ? 'A request you save without submitting will wait for you here.'
            : 'Submit a question or refer a resident’s matter to Council using “New request” above.'}
        />
      ) : (
        items.map((r) => {
          const pill = statusPill(r);
          return (
            <Pressable accessibilityRole="button"
              key={r.id}
              style={styles.card}
              onPress={() => (r.isDraft
                ? navigation.navigate('NewCouncillorRequest', { draftId: r.id })
                : navigation.navigate('CouncillorRequestDetail', { id: r.id, reference: r.referenceNumber }))}
            >
              <View style={styles.top}>
                <View style={styles.iconBox}>
                  <Ionicons name="document-text" size={22} color={tint.blue.fg} />
                </View>
                <View style={styles.fill}>
                  <Text style={styles.reqNo}>Request {r.referenceNumber}</Text>
                  {!!r.type && <Text style={styles.subtitle}>{r.type}</Text>}
                </View>
                <View style={[styles.pill, { backgroundColor: pill.bg }]}>
                  <Text style={[styles.pillText, { color: pill.fg }]}>{pill.label.toUpperCase()}</Text>
                </View>
              </View>

              {!!r.description && <Text style={styles.desc} numberOfLines={2}>{r.description}</Text>}

              <View style={styles.divider} />
              <View style={styles.metaRow}>
                <View>
                  <Text style={styles.metaLabel}>CREATED</Text>
                  <Text style={styles.metaValue}>{shortDate(r.receivedDate) || '—'}</Text>
                </View>
                {!r.isDraft && (
                  <View>
                    <Text style={styles.metaLabel}>DUE</Text>
                    <Text style={[styles.metaValue, r.overdue && styles.overdue]}>{shortDate(r.dueDate) || '—'}</Text>
                  </View>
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
  tabs: { flexDirection: 'row', gap: 8, marginBottom: spacing(3) },
  tab: { paddingHorizontal: 14, paddingVertical: 7, borderRadius: radius.pill, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.line },
  tabOn: { backgroundColor: colors.brand, borderColor: colors.brand },
  tabText: { color: colors.textDim, fontSize: fs(13), fontWeight: '600' },
  tabTextOn: { color: colors.white },
  card: { backgroundColor: colors.card, borderRadius: radius.md, padding: spacing(4), marginBottom: spacing(3), ...shadow.card },
  top: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  iconBox: { width: 44, height: 44, borderRadius: 10, backgroundColor: tint.blue.bg, alignItems: 'center', justifyContent: 'center' },
  reqNo: { fontSize: fs(16), fontWeight: '600', color: colors.text },
  subtitle: { color: colors.textDim, fontSize: fs(13), marginTop: 2 },
  pill: { borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 3, alignSelf: 'flex-start' },
  pillText: { fontSize: fs(11), fontWeight: '700', letterSpacing: 0.3 },
  desc: { color: colors.text, fontSize: fs(13.5), lineHeight: 19, marginTop: spacing(3) },
  divider: { height: 1, backgroundColor: colors.line, marginVertical: spacing(3) },
  metaRow: { flexDirection: 'row', gap: 32 },
  metaLabel: { color: colors.textDim, fontSize: fs(10.5), fontWeight: '700', letterSpacing: 0.6 },
  metaValue: { color: colors.text, fontSize: fs(13), marginTop: 2 },
  overdue: { color: tint.red.fg, fontWeight: '600' },
  /* moved from inline styles (Styling R3) */
  bottom3: { marginBottom: spacing(3) },
  fill: { flex: 1 },
}));
