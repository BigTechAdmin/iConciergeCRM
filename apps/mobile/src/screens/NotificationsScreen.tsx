import React, { useCallback, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '../components/icons';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, shadow, spacing, type, makeStyles, fs } from '../theme';
import { Screen } from '../components/Screen';
import { Banner, EmptyState, Loading } from '../components/ui';
import { PillButton, PillRow } from '../components/inputs';
import { portal } from '../api/portal';
import { PortalNotification } from '../api/types';
import { relativeTime } from '../util/format';
import { notificationIcon, notificationTint } from '../util/notify';
import type { AppScreenProps } from '../navigation/types';

/**
 * The resident's notification inbox — everything the council has sent them, and
 * only them: each row is a delivery on their own account, so marking read or
 * removing one touches their copy and nobody else's.
 *
 * Unread is the organising idea of the screen. Somebody opening this has one
 * question ("is there anything new?"), so unread items carry three cues at once
 * — a tinted left edge, a bold title and a dot — rather than one subtle
 * treatment that a reader has to hunt for in a list of twenty.
 */
export function NotificationsScreen({ navigation }: AppScreenProps<'Notifications'>) {
  const styles = useStyles();
  const [items, setItems] = useState<PortalNotification[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const load = useCallback(async () => {
    try {
      setError(null);
      const res = await portal.notifications();
      setItems(res.items || []);
    } catch (e: any) {
      setError(e?.message || 'Could not load your notifications.');
      setItems([]);
    }
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const onRefresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };

  const unread = (items || []).filter((n) => !n.readAt).length;

  /**
   * Mark read locally first, then tell the server. Read state is a convenience,
   * not a record: making the resident wait for a round trip before the bold text
   * relaxes would make every tap feel broken on a slow council connection. A
   * failure is quiet on purpose — the next load will show the truth, and an
   * error banner about a read receipt is noise.
   */
  const markRead = async (n: PortalNotification) => {
    if (n.readAt) return;
    const stamp = new Date().toISOString();
    setItems((cur) => (cur || []).map((x) => (x.id === n.id ? { ...x, readAt: stamp } : x)));
    try { await portal.markNotificationRead(n.id); }
    catch { setItems((cur) => (cur || []).map((x) => (x.id === n.id ? { ...x, readAt: null } : x))); }
  };

  const markAllRead = async () => {
    const before = items || [];
    const stamp = new Date().toISOString();
    setItems(before.map((x) => (x.readAt ? x : { ...x, readAt: stamp })));
    try { setError(null); await portal.markAllNotificationsRead(); }
    catch (e: any) { setItems(before); setError(e?.message || 'Could not mark those as read.'); }
  };

  /**
   * Removing takes the row out of the list immediately; if the server refuses,
   * it comes back where it was. Restoring the whole previous list rather than
   * re-inserting the one item keeps the order right without having to remember
   * where it sat.
   */
  const remove = async (n: PortalNotification) => {
    const before = items || [];
    setItems(before.filter((x) => x.id !== n.id));
    try { setError(null); await portal.deleteNotification(n.id); }
    catch (e: any) { setItems(before); setError(e?.message || 'Could not remove that notification.'); }
  };

  /**
   * `linkScreen` is typed into the database by staff when they compose a notice,
   * and old notices outlive app builds — so it can easily name a screen this
   * version does not have. Navigating to an unregistered route throws and takes
   * the app down, which is a spectacular way to fail at showing somebody a
   * message about their bin day. The navigator's own list of registered routes
   * is the honest check, and it costs nothing to ask.
   */
  const open = (n: PortalNotification) => {
    markRead(n);
    const target = (n.linkScreen || '').trim();
    const known = target && (navigation.getState().routeNames as string[]).includes(target);
    if (known) {
      (navigation.navigate as any)(target, n.linkParams ?? undefined);
      return;
    }
    // No usable destination: the message itself is all there is, so show it in
    // full rather than leaving the tap looking like it did nothing.
    setExpanded((e) => ({ ...e, [n.id]: !e[n.id] }));
  };

  return (
    <Screen title="Notifications" refreshing={refreshing} onRefresh={onRefresh}>
      <PillRow style={styles.bottom1}>
        <PillButton title="Notification settings" onPress={() => navigation.navigate('NotificationSettings')} />
        {unread > 0 && <PillButton title="Mark all as read" onPress={markAllRead} />}
      </PillRow>

      <Banner kind="error">{error}</Banner>

      {items === null ? (
        <Loading label="Loading your notifications…" />
      ) : items.length === 0 ? (
        <EmptyState
          icon={<Ionicons name="notifications-off-outline" size={44} color={colors.brandLight} />}
          title="No notifications"
          body="Council updates and alerts you’ve subscribed to will appear here."
        />
      ) : (
        items.map((n) => (
          <NotificationCard
            key={n.id}
            n={n}
            expanded={!!expanded[n.id]}
            onPress={() => open(n)}
            onRemove={() => remove(n)}
          />
        ))
      )}
    </Screen>
  );
}

/**
 * One notification. The body is clamped to two lines so a long notice cannot
 * push everything else off the screen, and expands in place on tap — the whole
 * text is the point of the message, so it must be readable without leaving the
 * list.
 *
 * Remove lives in the expanded state rather than on the collapsed card. Delete
 * next to a one-tap card is how people lose the notice they were trying to read,
 * and a swipe gesture would mean a gesture library this app deliberately does
 * not carry.
 */
function NotificationCard({
  n, expanded, onPress, onRemove,
}: { n: PortalNotification; expanded: boolean; onPress: () => void; onRemove: () => void }) {
  const styles = useStyles();
  const t = notificationTint(n.tone);
  const unread = !n.readAt;
  // The topic is the specific thing ("Bin collection changes"); the category is
  // the family it belongs to. Showing both when they exist tells the resident
  // exactly which subscription put this in front of them, which is what they
  // need in order to decide whether to turn it off.
  const label = [n.category, n.topic].filter(Boolean).join(' · ');

  // The card is a View and the tap-to-expand target is the row inside it, rather
  // than the card being one big button. Remove is a button too, and it used to
  // sit INSIDE that outer button: a control nested in a control, which is
  // invalid on the web build and leaves assistive technology to guess which of
  // the two a tap was meant for (WCAG 4.1.2, Level A). Same fault the action
  // sheets had, and the same fix: only the thing that is a control says it is
  // one. Nothing moves on screen, because the expanded row keeps the indent it
  // had inside the text column.
  return (
    <View style={[styles.card, unread && { borderLeftColor: t.fg }]}>
      <Pressable
        onPress={onPress}
        style={({ pressed }) => [styles.row, pressed && styles.pressed]}
        accessibilityRole="button"
        accessibilityLabel={`${unread ? 'Unread. ' : ''}${n.title}`}
      >
        <View style={[styles.iconCircle, { backgroundColor: t.bg }]}>
          <Ionicons name={notificationIcon(n.icon)} size={20} color={t.fg} />
        </View>
        <View style={styles.fill}>
          <View style={styles.titleRow}>
            <Text style={[styles.title, unread && styles.titleUnread]} numberOfLines={expanded ? undefined : 2}>
              {n.title}
            </Text>
            {unread && <View style={[styles.dot, { backgroundColor: t.fg }]} />}
          </View>
          {!!n.body && (
            <Text style={styles.body} numberOfLines={expanded ? undefined : 2}>{n.body}</Text>
          )}
          <View style={styles.metaRow}>
            {!!label && <Text style={[styles.meta, { color: t.fg }]} numberOfLines={1}>{label}</Text>}
            <Text style={styles.time}>{relativeTime(n.receivedAt)}</Text>
          </View>
        </View>
      </Pressable>
      {expanded && (
        <View style={styles.expandedRow}>
          {/* The reference is what a resident quotes when they ring the
              council about a notice, so it is worth showing — but only once
              they have opened the message, where it is context rather than
              clutter. */}
          <Text style={styles.reference}>{n.reference || ''}</Text>
          <Pressable onPress={onRemove} style={styles.removeBtn} hitSlop={8} accessibilityRole="button" accessibilityLabel="Remove this notification">
            <Text style={styles.remove}>Remove</Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

const useStyles = makeStyles(() => ({
  card: {
    backgroundColor: colors.card, borderRadius: radius.md, padding: spacing(4), marginBottom: spacing(3),
    // The left edge is always there, transparent when read, so a card does not
    // shift sideways by three pixels the moment it is opened.
    borderLeftWidth: 3, borderLeftColor: 'transparent',
    ...shadow.card,
  },
  row: { flexDirection: 'row', gap: 12 },
  iconCircle: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  titleRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  title: { ...type.body, color: colors.text, flex: 1 },
  titleUnread: { fontWeight: '700' },
  dot: { width: 9, height: 9, borderRadius: 5, marginTop: 5 },
  body: { color: colors.textDim, fontSize: fs(13.5), lineHeight: 19, marginTop: 3 },
  metaRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginTop: 6 },
  meta: { ...type.small, fontWeight: '600', flexShrink: 1 },
  time: { ...type.small, color: colors.textDim },
  expandedRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10,
    marginTop: spacing(3), paddingTop: spacing(3), borderTopWidth: 1, borderTopColor: colors.line,
    // This row used to live inside the text column, which started past the icon.
    // It is now a sibling of the whole row so that Remove is not nested inside
    // the card's own button, and 52 (the 40pt icon plus the row's 12pt gap) puts
    // it back under exactly the text it was under before.
    marginLeft: 52,
  },
  reference: { ...type.small, color: colors.textDim, flex: 1 },
  remove: { ...type.label, color: colors.danger },
  /* 44 HIGH. The word "Remove" is one line of label text, which is about 18
     pixels tall, and hitSlop does nothing on the web build this app is
     delivered as. This is the control that discards a notice a resident may
     still need, so it is the last one that should be easy to hit by accident
     and hard to hit on purpose. */
  removeBtn: { minHeight: 44, justifyContent: 'center' },
  /* moved from inline styles (Styling R3) */
  bottom1: { marginBottom: spacing(1) },
  pressed: { opacity: 0.9 },
  fill: { flex: 1 },
}));
