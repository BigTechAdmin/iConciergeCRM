import React, { useCallback, useState } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, spacing, tint, makeStyles, status, fs } from '../theme';
import { Banner, Button, Loading } from '../components/ui';
import { Screen } from '../components/Screen';
import { PhotoChooser } from '../components/PhotoChooser';
import { portal } from '../api/portal';
import { prettyStatus } from '../util/format';
import type { PickedImage } from '../util/image';
import type { AppScreenProps } from '../navigation/types';

const d = (v?: string | null) => v ? new Date(v).toLocaleDateString('en-AU', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' }) : 'To be scheduled';

// A function, not a table: it reads the live theme each time, so a council
// theme that arrives while the app is open recolours these pills too.
const STATUS = (): Record<string, { label: string; bg: string; fg: string }> => ({
  draft: { label: 'Draft', bg: status.final.bg, fg: status.final.fg },
  requested: { label: 'Requested', bg: status.draft.bg, fg: status.pending.fg },
  scheduled: { label: 'Scheduled', bg: status.new.bg, fg: status.new.fg },
  collected: { label: 'Collected', bg: status.active.bg, fg: status.ok.fg },
  cancelled: { label: 'Cancelled', bg: status.final.bg, fg: status.final.fg },
});
/** An unrecognised status used to reach the resident spelled exactly as the
 *  database spells it. Tidy it into English instead. */
const pillFor = (s: string) => STATUS()[s] || { label: prettyStatus(s), bg: status.final.bg, fg: status.final.fg };

export function WasteBookingDetailScreen({ route, navigation }: AppScreenProps<'WasteBookingDetail'>) {
  const styles = useStyles();
  const { id, reference } = route.params;
  const [b, setB] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** The camera was refused and the library opened instead — see PhotoChooser. It
   *  goes in this screen's own info Banner, which is mounted before it has
   *  anything to say and is therefore a region a screen reader was already
   *  watching (WCAG 4.1.3). */
  const [photoNote, setPhotoNote] = useState<string | null>(null);
  const [busy, setBusy] = useState<'confirm' | 'cancel' | 'photo' | null>(null);
  const [confirming, setConfirming] = useState(false);
  // The photo may not load even though the booking says it has one (an expired
  // ticket, say), so fall back to the "add one" affordance rather than leaving a
  // grey rectangle that reads as a broken app.
  const [failed, setFailed] = useState<Set<number>>(new Set());

  const load = useCallback(async () => {
    try { setError(null); setFailed(new Set()); setB(await portal.wasteBooking(id)); }
    catch (e: any) { setError(e?.message || 'Could not load this booking.'); }
  }, [id]);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  const confirmDraft = async () => {
    setBusy('confirm'); setError(null); setNotice(null);
    try { await portal.confirmWasteDraft(id); setNotice('Your draft has been confirmed and sent to the council.'); await load(); }
    catch (e: any) { setError(e?.message || 'Could not confirm the booking.'); }
    finally { setBusy(null); }
  };
  const cancel = async () => {
    setBusy('cancel'); setError(null); setNotice(null);
    try { await portal.cancelWasteBooking(id, 'Cancelled by resident'); setNotice('Your booking has been cancelled.'); setConfirming(false); await load(); }
    catch (e: any) { setError(e?.message || 'Could not cancel the booking.'); }
    finally { setBusy(null); }
  };

  /**
   * Attach (or replace) the photo of the items after the booking was made — the
   * common case being a resident who ticked iWasteless and then realised nobody
   * can see what they are giving away.
   *
   * ---- WHY THIS SCREEN NOW OFFERS THE CAMERA FIRST -------------------------
   *
   * It was the last photo step in the app still opening the photo LIBRARY as its
   * only option, and it is the one where standing in front of the pile is most
   * likely: the resident is in the driveway, looking at the mattress, deciding
   * whether a neighbour would take it. Every other photo step in this app —
   * lodging a request, commenting on one, making the booking in the first place —
   * offers "Take a photo" as the primary control, so this one being different was
   * a thing to learn twice for no reason. It is the same component
   * (components/PhotoChooser.tsx), so the camera, the desktop fallback and the
   * accessible names all come from one place.
   *
   * The upload stays here, because only this screen knows which booking the photo
   * belongs to and where its messages go — the chooser deliberately holds none of
   * its own, so a camera refusal lands in the Banner above, which was already on
   * the screen and is therefore already a live region (WCAG 4.1.3).
   */
  const addPhoto = async (img: PickedImage) => {
    setError(null);
    // Progress goes through the Banner that is already on the screen and already a
    // live region, rather than into a word inside the control the resident has just
    // left. The same region then carries the outcome.
    setNotice('Uploading your photo…');
    setBusy('photo');
    try {
      await portal.addWasteBookingPhoto(id, { dataBase64: img.dataBase64, contentType: img.contentType, filename: img.filename });
      setNotice('Your photo has been added.');
      await load();
    } catch (e: any) { setNotice(null); setError(e?.message || 'Could not add the photo.'); }
    finally { setBusy(null); }
  };

  const Row = ({ label, value }: { label: string; value?: string | null }) => value ? (
    <View style={styles.row}><Text style={styles.rLabel}>{label}</Text><Text style={styles.rVal}>{value}</Text></View>
  ) : null;

  const active = b && !['collected', 'cancelled'].includes(b.status);
  const photoList: string[] = b ? ((b.photoPaths && b.photoPaths.length) ? b.photoPaths : (b.photoPath ? [b.photoPath] : [])) : [];
  const canEdit = active && (b.status === 'draft' || b.canModify !== false);

  return (
    <Screen title={`Booking · ${reference || ''}`.trim()} scroll>
      <Banner kind="error">{error}</Banner>
      <Banner kind="success">{notice}</Banner>
      {/* Unconditional, like every Banner in this app. */}
      <Banner kind="info">{photoNote}</Banner>
      {!b && !error ? <Loading label="Loading booking…" /> : b ? (
        <>
          <View style={styles.head}>
            <Text style={styles.type}>{b.type || 'Collection'}</Text>
            {(() => { const pill = pillFor(b.status); return <View style={[styles.pill, { backgroundColor: pill.bg }]}><Text style={[styles.pillText, { color: pill.fg }]}>{pill.label}</Text></View>; })()}
          </View>
          <Text style={styles.num}>{b.bookingNumber}</Text>

          <View style={styles.card}>
            <Row label="Collection day" value={d(b.collectionDate)} />
            <Row label="Location" value={b.location} />
            <Row label="Notes" value={b.description} />
            {b.chargeable && Number(b.feeAmount) > 0 ? <Row label="Fee" value={`$${Number(b.feeAmount).toFixed(2)}`} /> : null}
            {b.iwasteless ? <Row label="iWasteless" value={b.noticeboardStatus === 'claimed' ? 'Claimed by a neighbour' : b.noticeboardStatus === 'active' ? 'Listed on the reuse noticeboard' : 'Reuse noticeboard opt-in'} /> : null}
          </View>

          {/* The photo of the items — the same picture the noticeboard shows, so
              the resident can see exactly what a neighbour sees.

              THE CAMERA IS THE FIRST BUTTON, as it is on every other photo step
              in this app. See the note on addPhoto above: this screen was the one
              left behind, and it is the one where the resident is most likely to
              be standing in the driveway looking at the thing. Progress and
              completion are reported through the success Banner at the top of
              this screen, which is mounted before it has anything to say. */}
          <Text style={styles.section}>{photoList.length > 1 ? `Photos (${photoList.length})` : 'Photo'}</Text>
          {photoList.map((path: string, i: number) => !failed.has(i) && (
            <Image key={path} accessibilityLabel={`Photo ${i + 1} of the items`} source={{ uri: portal.wasteBookingPhotoUri(path) }}
              style={[styles.photo, styles.bottom3]} resizeMode="cover"
              onError={() => setFailed((f) => new Set(f).add(i))} />
          ))}
          {photoList.length === 0 && !active && <Text style={styles.closedNote}>No photo was supplied.</Text>}
          {active && photoList.length < 6 && (
            <View>
              <Text style={styles.photoHint}>
                {photoList.length
                  ? 'Add another photo, for example one for each item:'
                  : b.iwasteless
                    ? 'Add a photo so neighbours can see the item on the reuse noticeboard.'
                    : 'Add a photo of the items so the crew know what they are collecting.'}
              </Text>
              <PhotoChooser compact={photoList.length > 0} onPicked={addPhoto} onError={setError} onNote={setPhotoNote} />
            </View>
          )}

          {(b.items || []).length > 0 && (
            <>
              <Text style={styles.section}>Items</Text>
              <View style={styles.card}>
                {b.items.map((it: any, i: number) => (
                  <View key={i} style={styles.row}><Text style={styles.rLabel}>{it.description}</Text><Text style={styles.rVal}>×{it.quantity}</Text></View>
                ))}
              </View>
            </>
          )}

          {(b.fields || []).some((f: any) => b.intakeData && b.intakeData[f.fieldKey]) && (
            <>
              <Text style={styles.section}>Collection details</Text>
              <View style={styles.card}>
                {(b.fields || []).map((f: any) => b.intakeData?.[f.fieldKey] ? <Row key={f.fieldKey} label={f.label} value={String(b.intakeData[f.fieldKey])} /> : null)}
              </View>
            </>
          )}

          {active && (
            <View style={styles.top4}>
              {b.status === 'draft' && <Button title={busy === 'confirm' ? 'Confirming…' : 'Confirm booking'} busy={busy === 'confirm'} onPress={confirmDraft} style={styles.bottom2} />}
              {canEdit && <Button title="Edit booking" variant="ghost" onPress={() => navigation.navigate('NewWasteBooking', { id })} style={styles.bottom2} />}
              {/* The council's cut-off, said while it still matters. The server
                  has always returned `changeDeadline`, and the screen only ever
                  mentioned it in the past tense — "changes have closed" — after
                  it was too late to act on. Somebody who needs to add an item or
                  move the date needs to know they have until Friday BEFORE
                  Friday. */}
              {canEdit && !!b.changeDeadline && (
                <Text style={styles.deadlineNote}>
                  You can change or cancel this booking until {d(b.changeDeadline)}. After that the collection run is
                  set and the council has to be rung.
                </Text>
              )}
              {confirming ? (
                <View style={styles.confirmBox}>
                  <Text style={styles.confirmText}>Cancel this booking?</Text>
                  <View style={styles.rowGap}>
                    <Button title="Keep it" variant="ghost" onPress={() => setConfirming(false)} style={styles.fill} />
                    <Button title="Yes, cancel" variant="danger" busy={busy === 'cancel'} onPress={cancel} style={styles.fill} />
                  </View>
                </View>
              ) : (
                <Button title="Cancel booking" variant="danger" onPress={() => setConfirming(true)} />
              )}
              {b.canModify === false && b.status !== 'draft' && (
                <Text style={styles.closedNote}>
                  Changes for this booking closed{b.changeDeadline ? ` on ${d(b.changeDeadline)}` : ''}, so the collection run is
                  already set. Ring the council if something has to change.
                </Text>
              )}
            </View>
          )}
        </>
      ) : null}
    </Screen>
  );
}

const useStyles = makeStyles(() => ({
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  type: { fontSize: fs(18), fontWeight: '700', color: colors.brand, flex: 1 },
  num: { color: colors.textDim, fontSize: fs(13), marginTop: 2 },
  pill: { borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 3 },
  pillText: { fontSize: fs(11), fontWeight: '600' },
  card: { backgroundColor: colors.card, borderRadius: radius.md, padding: spacing(4), marginTop: spacing(3), borderWidth: 1, borderColor: colors.line },
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: 12, paddingVertical: 5 },
  rLabel: { color: colors.textDim, fontSize: fs(13), flexShrink: 1 },
  rVal: { color: colors.text, fontSize: fs(13), fontWeight: '600', textAlign: 'right', flexShrink: 1, maxWidth: '60%' },
  section: { fontSize: fs(12), fontWeight: '700', color: colors.textDim, textTransform: 'uppercase', letterSpacing: 0.5, marginTop: spacing(4), marginBottom: spacing(1) },
  confirmBox: { backgroundColor: colors.dangerBg, borderRadius: radius.sm, padding: spacing(3) },
  confirmText: { color: colors.danger, fontWeight: '600', fontSize: fs(13), marginBottom: spacing(2) },
  closedNote: { color: colors.textDim, fontSize: fs(12), marginTop: spacing(2), lineHeight: 17 },
  deadlineNote: { color: colors.textDim, fontSize: fs(12.5), marginBottom: spacing(3), lineHeight: 18 },
  photo: { width: '100%', height: 190, borderRadius: radius.md, backgroundColor: colors.line, marginTop: spacing(2) },
  photoHint: { color: colors.textDim, fontSize: fs(12.5), lineHeight: 18, marginTop: spacing(2), marginBottom: spacing(2) },
  /* moved from inline styles (Styling R3) */
  bottom3: { marginBottom: spacing(3) },
  top4: { marginTop: spacing(4) },
  bottom2: { marginBottom: spacing(2) },
  rowGap: { flexDirection: 'row', gap: 10 },
  fill: { flex: 1 },
}));
