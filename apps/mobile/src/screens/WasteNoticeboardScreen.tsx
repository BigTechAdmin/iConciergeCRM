import React, { useCallback, useState } from 'react';
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '../components/icons';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, shadow, spacing, tint, makeStyles, fs } from '../theme';
import { Banner, Button, EmptyState, Lede, Loading, PrivacyNote } from '../components/ui';
import { PillButton, PillRow } from '../components/inputs';
import { Screen } from '../components/Screen';
import { portal } from '../api/portal';
import { useAuth } from '../auth/AuthContext';
import type { AppScreenProps } from '../navigation/types';

const d = (v?: string | null) => v ? new Date(v).toLocaleDateString('en-AU', { day: '2-digit', month: 'short', year: 'numeric' }) : '';

/**
 * The iWasteless reuse noticeboard — free items neighbours have listed for pickup
 * before their hard-waste collection. A resident can browse here, or list their
 * own items by booking a collection with the noticeboard option turned on.
 */
export function WasteNoticeboardScreen({ navigation }: AppScreenProps<'WasteNoticeboard'>) {
  const { isModuleOn } = useAuth();
  const [items, setItems] = useState<Awaited<ReturnType<typeof portal.wasteNoticeboard>> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try { setError(null); setItems(await portal.wasteNoticeboard()); }
    catch (e: any) { setError(e?.message || 'Could not load the noticeboard.'); setItems([]); }
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const onRefresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };

  // The giver can take their own listing down; nobody can claim anybody else's.
  // See the note on ListingCard for why the board deliberately stops there.
  const withdraw = async (id: string) => {
    setBusyId(id); setError(null); setNotice(null);
    try { await portal.withdrawNoticeboardListing(id); setNotice('Your listing has been removed from the noticeboard.'); await load(); }
    catch (e: any) { setError(e?.message || 'Could not remove your listing.'); }
    finally { setBusyId(null); }
  };

  return (
    <Screen title="iWasteless Noticeboard" refreshing={refreshing} onRefresh={onRefresh}>
      {/* ---- SEVENTY-FOUR WORDS USED TO SIT ABOVE THE FIRST ITEM -------------
          Measured on a 420-pixel screen, the two paragraphs that were here filled
          the top third before a resident saw a single thing on offer, on a screen
          whose entire job is "here is what the neighbours are putting out".
          The first is now one line that says what the board is. What it dropped
          was the instruction on HOW TO LIST, which was being given to a resident
          who had come to look rather than to list, and which the button directly
          below says anyway.
          The second is the privacy sentence, and it has not been shortened or
          softened — it has been MOVED to sit with the button it is about, three
          lines further down. It was addressed to the resident about to list their
          own items, and it was being read by everyone else first. It is also said
          again in full on the booking form, with the exact text they are about to
          publish, which is where consent actually belongs. */}
      <Lede>Free items neighbours are putting out before their hard-waste collection. Collect anything useful from the kerb before collection day.</Lede>
      {/* Listing an item means booking a hard-waste collection, which is a
          different module and one a council can switch off on its own. Offering
          the button anyway would send a resident to a screen that isn't there. */}
      {isModuleOn('waste_bookings') && (
        <>
          <PillRow>
            <PillButton title="List my items" onPress={() => navigation.navigate('NewWasteBooking', { iwasteless: true })} />
          </PillRow>
          {/* The board's own cards make it plain that a listing carries an
              address, because every one of them shows one — but the resident
              about to press "List my items" is looking at OTHER people's
              addresses and has no reason to connect that to their own. Beneath
              the button rather than above the whole board, because it is about
              the button; said again in full on the booking form, with the exact
              text they are about to publish. */}
          <PrivacyNote>Listing your own items shows your collection address here, to every resident signed in to the app. Your name is never shown, and you can take a listing down at any time.</PrivacyNote>
        </>
      )}
      <Banner kind="error">{error}</Banner>
      <Banner kind="success">{notice}</Banner>
      {items === null ? (
        <Loading label="Loading the noticeboard…" />
      ) : items.length === 0 ? (
        <EmptyState icon={<Ionicons name="leaf-outline" size={44} color={colors.brandLight} />}
          title="Nothing listed right now"
          body="When residents list items to give away, they'll appear here." />
      ) : (
        items.map((n) => <ListingCard key={n.id} n={n} busy={busyId === n.id} onWithdraw={() => withdraw(n.id)} />)
      )}
    </Screen>
  );
}

type Listing = Awaited<ReturnType<typeof portal.wasteNoticeboard>>[number];

/**
 * One listing.
 *
 * The photo is the point of a reuse noticeboard — someone decides whether to
 * drive across the suburb for a chest of drawers by looking at it — so the card
 * leads with it, and degrades honestly when there isn't one: a labelled
 * placeholder rather than an empty grey rectangle that reads as a broken image.
 *
 * `failed` covers the case where the photo exists but will not load (an expired
 * ticket, say). Falling back to the placeholder means a transient problem looks
 * like "no photo", not like a broken app.
 */
function ListingCard({ n, busy, onWithdraw }: { n: Listing; busy: boolean; onWithdraw: () => void }) {
  const styles = useStyles();
  const [failed, setFailed] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const showPhoto = !!n.photoPath && !failed;
  return (
    <View style={styles.card}>
      {showPhoto ? (
        <Image
          source={{ uri: portal.noticeboardPhotoUri(n.photoPath!) }}
          style={styles.photo}
          resizeMode="cover"
          onError={() => setFailed(true)}
        />
      ) : (
        <View style={[styles.photo, styles.photoEmpty]}>
          <Ionicons name="image-outline" size={30} color={colors.brandLight} />
          <Text style={styles.photoEmptyText}>No photo supplied</Text>
        </View>
      )}
      <View style={styles.body}>
        {!!n.displayLocation && (
          <Text style={styles.address}>
            <Ionicons name="location" size={13} color={colors.brand} /> {n.displayLocation}
          </Text>
        )}
        <View style={styles.divider} />
        <Text style={styles.desc}>{n.description || 'Household items'}</Text>
        {!!n.type && <Text style={styles.type}>{n.type}</Text>}
        {!!n.proposedCollectionDate && (
          <View style={styles.chip}>
            <Ionicons name="calendar-outline" size={13} color={tint.green.fg} />
            <Text style={styles.chipText}>Collection: {d(n.proposedCollectionDate)}</Text>
          </View>
        )}
        {/* The giver gets a way to take their own item down. Everyone else gets
            nothing to press — and that is the design, not an omission. A claim
            button promises a reservation the council cannot enforce: the item is
            on a kerb and anyone walking past can take it, so "claimed" would be a
            promise the board has no way to keep. A noticeboard says what is out
            there; the kerb decides the rest. */}
        {n.mine && (
          confirming ? (
            <View style={styles.confirmBox}>
              <Text style={styles.confirmText}>Remove this listing from the noticeboard?</Text>
              <View style={styles.rowGap}>
                <Button title="Keep it" variant="ghost" onPress={() => setConfirming(false)} style={styles.fill} />
                <Button title="Yes, remove" variant="danger" busy={busy} onPress={onWithdraw} style={styles.fill} />
              </View>
            </View>
          ) : (
            <View style={styles.ownRow}>
              <Text style={styles.ownTag}>Your listing</Text>
              <Pressable
                accessibilityRole="button"
                /* The name says WHICH listing. A screen reader's control list is
                   otherwise several rows all called "Remove". */
                accessibilityLabel={`Remove your listing: ${n.description || 'your items'}`}
                onPress={() => setConfirming(true)}
                /* 44 HIGH, PADDED OUT TO IT. This was a bare <Text> inside a
                   Pressable and measured 51 by 15 in the shipped bundle: the
                   smallest target in the resident app, and the one that is
                   destructive. The horizontal padding also pulls it clear of the
                   "Your listing" tag beside it, so a mis-tap lands on neither. */
                style={styles.removeBtn}
              ><Text style={styles.removeLink}>Remove</Text></Pressable>
            </View>
          )
        )}
      </View>
    </View>
  );
}

const useStyles = makeStyles(() => ({
  // colors.text rather than textDim: this is a disclosure, and a disclosure set
  // in the caption grey is a disclosure that was written to be skipped.
  card: { backgroundColor: colors.card, borderRadius: radius.md, marginBottom: spacing(3), overflow: 'hidden', ...shadow.card },
  photo: { width: '100%', height: 190, backgroundColor: colors.line },
  photoEmpty: { alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: tint.teal.bg },
  photoEmptyText: { color: colors.textDim, fontSize: fs(12.5) },
  body: { padding: spacing(4) },
  address: { color: colors.brand, fontSize: fs(14), fontWeight: '600' },
  divider: { height: 1, backgroundColor: colors.line, marginVertical: spacing(3) },
  desc: { fontSize: fs(15), fontWeight: '600', color: colors.text },
  type: { color: tint.teal.fg, fontSize: fs(12.5), fontWeight: '600', marginTop: 2 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', marginTop: spacing(3), backgroundColor: tint.green.bg, borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 5 },
  chipText: { color: tint.green.fg, fontSize: fs(12.5), fontWeight: '600' },
  ownRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginTop: spacing(3) },
  ownTag: { color: tint.teal.fg, fontSize: fs(12.5), fontWeight: '700' },
  removeBtn: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 10, marginRight: -10 },
  removeLink: { color: colors.danger, fontSize: fs(13), fontWeight: '600' },
  confirmBox: { backgroundColor: colors.dangerBg, borderRadius: radius.sm, padding: spacing(3), marginTop: spacing(3) },
  confirmText: { color: colors.danger, fontWeight: '600', fontSize: fs(13), marginBottom: spacing(2) },
  /* moved from inline styles (Styling R3) */
  rowGap: { flexDirection: 'row', gap: 10 },
  fill: { flex: 1 },
}));
