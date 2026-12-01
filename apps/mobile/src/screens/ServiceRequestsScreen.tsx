import React, { useCallback, useEffect, useState } from 'react';
import { Image, Modal, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '../components/icons';
import { useFocusEffect } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { colors, radius, shadow, spacing, statusPill, tint, type, makeStyles, fs } from '../theme';
import { Banner, EmptyState, Loading } from '../components/ui';
import { PillButton, PillRow } from '../components/inputs';
import { Screen } from '../components/Screen';
import { portal } from '../api/portal';
import { ServiceRequest } from '../api/types';
import { shortDate } from '../util/format';
import type { AppScreenProps, AppStackParamList } from '../navigation/types';

export function ServiceRequestsScreen({ navigation }: AppScreenProps<'ServiceRequests'>) {
  const [drafts, setDrafts] = useState(false);
  const [items, setItems] = useState<ServiceRequest[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [sheet, setSheet] = useState<ServiceRequest | null>(null);

  const load = useCallback(async (showDrafts: boolean) => {
    try {
      setError(null);
      setItems(showDrafts ? await portal.serviceRequestDrafts() : await portal.serviceRequests());
    } catch (e: any) {
      setError(e?.message || 'Could not load your requests.');
      setItems([]);
    }
  }, []);

  useFocusEffect(useCallback(() => { setItems(null); load(drafts); }, [load, drafts]));
  const onRefresh = async () => { setRefreshing(true); await load(drafts); setRefreshing(false); };

  return (
    <Screen title="My Service Requests" refreshing={refreshing} onRefresh={onRefresh}>
      <PillRow>
        {/* ONE SCREEN, TWO DOORS. This is not the old arrangement coming back.
            There used to be an "AI Request" pill leading to a SEPARATE screen
            that asked the same question and handed its answer to this one: two
            nearly identical journeys to choose between, and the AI one never
            showed the resident which request type it had picked. That is still
            gone, and it should stay gone.
            What both pills open is the SAME screen, with the same review card
            and the same two pickers. "Describe it and we'll sort it" only says
            which way of using it the resident is starting with, and puts the
            cursor in the description box. Hiding the AI behind "Create a
            Request", where it also looked unavailable until something had been
            typed, meant a resident had to walk into a form and read a dimmed
            chip to find out the feature existed at all. */}
        <PillButton title="Create a Request" onPress={() => navigation.navigate('NewServiceRequest')} />
        {/* "Describe it and we'll sort it" is now the Concierge, opened at
            "Get it done" (11 November, Changes for Claude v1): the resident
            describes the problem in their own words and the Concierge lodges it
            as a service request, with the request number in the reply. */}
        <PillButton title="Ask the Concierge"
                    onPress={() => navigation.navigate('Assistant', { mode: 'do' })} />
        <PillButton title={drafts ? 'View All Requests' : 'View Draft Requests'} onPress={() => setDrafts((d) => !d)} />
        <PillButton title="Feedback or a complaint" onPress={() => navigation.navigate('Complaints')} />
      </PillRow>

      <Banner kind="error">{error}</Banner>

      {items === null ? (
        <Loading label="Loading your requests…" />
      ) : items.length === 0 ? (
        <EmptyState
          icon={<Ionicons name="clipboard-outline" size={44} color={colors.brandLight} />}
          title={drafts ? 'No draft requests' : 'No requests yet'}
          body={drafts ? 'Requests you start but don’t submit are saved here.' : 'Tap “Create a Request” to report something to the council.'}
        />
      ) : (
        items.map((r) => <RequestCard key={r.id} r={r} onPress={() => setSheet(r)} />)
      )}
      <ActionSheet request={sheet} onClose={() => setSheet(null)} navigation={navigation} />
    </Screen>
  );
}

function ActionSheet({ request, onClose, navigation }: { request: ServiceRequest | null; onClose: () => void; navigation: NativeStackNavigationProp<AppStackParamList> }) {
  const styles = useStyles();
  // ---- Escape closes it, on the web build -----------------------------------
  // The same listener the drawer menu in AppHeader carries, for the same reason.
  // `onRequestClose` is the Android hardware back button and nothing else, and
  // React Native's Modal handles no keys of its own, so on the PWA residents
  // actually run there was no key that dismissed this sheet at all: a keyboard
  // user who opened it was stuck in it (WCAG 2.1.2, No Keyboard Trap, Level A).
  // The hook sits above the early return so its position never changes between
  // renders.
  useEffect(() => {
    if (!request || Platform.OS !== 'web') return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    const doc = (globalThis as { document?: Document }).document;
    doc?.addEventListener('keydown', onKey, true);
    return () => doc?.removeEventListener('keydown', onKey, true);
  }, [request, onClose]);

  if (!request) return null;
  const r = request;
  const go = (screen: 'ServiceRequestDetail' | 'AddComment' | 'RateRequest') => {
    onClose();
    navigation.navigate(screen, { id: r.id, reference: r.referenceNumber });
  };
  const finalised = !!r.finalisedDate;
  /* A request the resident only LINKED THEIR REPORT TO is somebody else's
   * record, and both of the actions below are refused on one with a 403 (see
   * portal.service.ts: "You can only comment on / rate a request you lodged
   * yourself"). This sheet was gating Comment on `isDraft` alone and Rate on
   * "not finalised" alone, and looking at `alsoReported` in neither, so both
   * rows were offered on a linked report. Comment took the resident to a form,
   * let them write an update and attach a photo, and answered with a red banner
   * and no way forward. Rate was worse: the whole survey drew, and two 0 to 10
   * scales and the comment were filled in before anything refused.
   *
   * The DETAIL screen has had this right all along, because the server hands it
   * `canComment` and `canRate` and it simply draws what it is told. The list has
   * no such fields on its rows, so it reads the flag they are derived from. The
   * wording is its own: "unavailable until…" would be a promise, and this one
   * never becomes available. */
  const linked = !!r.alsoReported;
  const linkedNote = 'Only the person who lodged it can add to this';
  const rows: { label: string; icon: keyof typeof Ionicons.glyphMap; onPress: () => void; disabled?: boolean; note?: string }[] = [
    { label: 'View', icon: 'eye-outline', onPress: () => go('ServiceRequestDetail') },
    // Carrying on with an unfinished draft is the whole reason the drafts list
    // exists, and it was the one thing this sheet could not do: every row it
    // offered a draft was either disabled or a dead end, so the way back into
    // one was to open it and find the button on the detail screen.
    ...(r.isDraft ? [{
      label: 'Continue editing', icon: 'create-outline' as keyof typeof Ionicons.glyphMap,
      onPress: () => { onClose(); navigation.navigate('NewServiceRequest', { draftId: r.id }); },
    }] : []),
    // The notes say "Unavailable until…" rather than naming the next step on its
    // own. The row is dimmed to 45% and nothing else said it was off, so the one
    // thing a resident had to notice was carried by opacity alone, which is no
    // use to anybody who cannot see it or cannot see it well (WCAG 1.4.1). The
    // wording now carries it, and the accessible name below repeats it.
    {
      label: 'Comment', icon: 'chatbubble-ellipses-outline', onPress: () => go('AddComment'),
      disabled: r.isDraft || linked,
      note: linked ? linkedNote : r.isDraft ? 'Unavailable until you submit the request' : undefined,
    },
    {
      label: 'Feedback & Rate', icon: 'star-outline', onPress: () => go('RateRequest'),
      disabled: !finalised || linked,
      // The linked case is named first: a linked report can be finalised too,
      // and "unavailable until the request is finalised" would then be both
      // wrong and a promise that never comes good.
      note: linked ? linkedNote : finalised ? undefined : 'Unavailable until the request is finalised',
    },
  ];
  return (
    /* The NAME goes on the Modal, not on the panel: react-native-web renders
       its own full-screen `role="dialog" aria-modal="true"` View into a portal
       whatever the app does, so declaring a second dialog inside it announced
       two nested modal dialogs with the outer one nameless (WCAG 4.1.2). See
       the same change in components/AppHeader.tsx. */
    <Modal visible transparent animationType="slide" onRequestClose={onClose}
      {...({ 'aria-label': `Actions for request ${r.referenceNumber}` } as any)}>
      {/* The scrim carries NO role, exactly as AppHeader's does. It is a
          tap-anywhere-to-close convenience that duplicates Escape and the
          Cancel row; calling it a button announced a control that is not one
          AND nested this whole sheet, its title and every row, inside a button,
          which is invalid and which assistive technology flattens into one run
          of nonsense (WCAG 4.1.2, Level A). `tabIndex={-1}` is the other half:
          React Native Web makes every Pressable focusable whether it asks to be
          or not, so without it the scrim stays a full-screen tab stop that does
          nothing. A mouse and a finger do not use tabindex, so click-to-close is
          unaffected. */}
      <Pressable tabIndex={-1} style={styles.sheetScrim} onPress={onClose} /* a11y-ok: a roleless scrim is deliberate, see the note above */>
        {/* The dialog and its name are on the <Modal> above. `tabIndex={-1}`
            stays for the same reason as the scrim: this panel's onPress exists
            only to stop a tap on the sheet closing it, so it must not also be a
            tab stop that appears to be a control and does nothing. */}
        <Pressable tabIndex={-1} style={styles.sheet} onPress={() => {}} /* a11y-ok: the dialog and its name are on the <Modal>; this panel's onPress only stops a tap on the sheet closing it, so it is neither a control nor a tab stop */>
          {/* The sheet is the whole of what a screen reader can see while it is
              open, and its title was a plain <Text>: no heading, so no
              structure to navigate by (WCAG 1.3.1, Level A). */}
          <Text accessibilityRole="header" aria-level={2} style={styles.sheetTitle}>Request {r.referenceNumber}</Text>
          {/* The rows are a menu of actions. A `menuitem` is only valid inside a
              `menu`, so the container carries the role and the items are its
              direct children. */}
          <View role="menu" aria-label={`Actions for request ${r.referenceNumber}`}>
            {rows.map((row, i) => (
              // `disabled` is what tells a screen reader the row is off, and
              // `aria-disabled` is written out beside it because
              // react-native-web 0.19 maps no part of `accessibilityState`.
              // Dropping the handler alone left the row announced as "Comment,
              // menu item", available, and tapping it simply did nothing, which
              // reads as a broken app rather than as a step that comes later.
              // The name carries the reason too, since the note beside the
              // label is a separate run of text a screen reader may not join to it.
              <Pressable accessibilityRole="menuitem"
                key={i}
                disabled={row.disabled}
                accessibilityState={{ disabled: !!row.disabled }}
                aria-disabled={row.disabled ? true : undefined}
                accessibilityLabel={row.disabled ? `${row.label}. ${row.note || 'Unavailable.'}` : row.label}
                onPress={row.disabled ? undefined : row.onPress}
                style={({ pressed }) => [styles.sheetRow, pressed && !row.disabled && styles.brandDimBg, row.disabled && styles.pressFaded]}
              >
                <Ionicons name={row.icon} size={22} color={colors.brand} style={styles.hspacerPx30} />
                <Text style={styles.sheetRowText}>{row.label}</Text>
                {!!row.note && <Text style={styles.sheetNote}>{row.note}</Text>}
              </Pressable>
            ))}
          </View>
          <Pressable accessibilityRole="button" onPress={onClose} style={styles.sheetCancel}><Text style={styles.sheetCancelText}>Cancel</Text></Pressable>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

/**
 * One request as a card.
 *
 * The picture needs care, and this card used to get it wrong. The server offers
 * TWO ways to show a request's photo and the card read only one of them:
 *
 *   • `thumb` — a small image inlined as a data URL. Draws immediately, needs no
 *     second request and no Authorization header, which the shipped web build
 *     cannot send from an <Image> anyway.
 *   • `photoUrl` — a short-lived signed link to the photo endpoint, which also
 *     needs no header, and which the server sets for EVERY request with a photo.
 *
 * `photoUrl` exists precisely for the case where there is no inline thumbnail,
 * and this card ignored it — so a resident who photographed a pothole with an
 * actual phone (2–5 MB, far past what the server will inline) uploaded a picture
 * and then saw a card with nothing on it, which looks like the upload failed.
 *
 * The three states are therefore: thumbnail, else signed link, else nothing at
 * all — and `photoFailed` is the fourth, copied from the noticeboard card for
 * the same reason it exists there. A photo that will not load (an expired
 * ticket, a dropped connection) must degrade to something that says so; an empty
 * grey square reads as a broken app and tells the resident nothing.
 */
function RequestCard({ r, onPress }: { r: ServiceRequest; onPress: () => void }) {
  const styles = useStyles();
  const [photoFailed, setPhotoFailed] = useState(false);
  const pill = statusPill(r);
  const subtitle = [r.category, r.type].filter(Boolean).join(' / ') || 'Request';
  // Prefer the thumbnail, fall back to the signed link. A data URL is already
  // complete; `photoUrl` is a PATH and has to be joined to the API base, or the
  // browser resolves it against the app's own static server and silently gets
  // index.html where the image bytes should be.
  const photoUri = r.thumb || (r.photoUrl ? portal.requestPhotoUri(r.photoUrl) : null);
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [styles.card, pressed && styles.pressed]}>
      <View style={styles.top}>
        <Text style={styles.reqNo} numberOfLines={2}>Request {r.referenceNumber}</Text>
        <View style={[styles.pill, { backgroundColor: pill.bg }]}>
          <Text style={[styles.pillText, { color: pill.fg }]}>{pill.label}</Text>
        </View>
      </View>
      <Text style={styles.subtitle} numberOfLines={2}>{subtitle}</Text>
      {r.alsoReported && (
        <View style={styles.alsoBadge}>
          <Ionicons name="link" size={11} color={tint.teal.fg} />
          <Text style={styles.alsoText}>You linked your report to this</Text>
        </View>
      )}

      <View style={styles.divider} />

      <View style={styles.bottom}>
        <View style={styles.fill}>
          {/* `locationLabel` is not a nicety, it is the ONLY location a linked
              report has. The server deliberately nulls `property` and `location`
              on a request the resident merely corroborated (it is another
              household's address) and supplies "At this location" or "Nearby"
              in their place. Reading only the first two dropped the card through
              to a bare dash, so the resident's own linked report was the one
              card on the screen with no address at all, which reads as a broken
              record rather than as somebody else's privacy being kept. */}
          <Text style={styles.address} numberOfLines={2}>{r.property || r.location || r.locationLabel || '—'}</Text>
          <View style={styles.dates}>
            <View>
              <Text style={styles.dateLabel}>Created</Text>
              <Text style={styles.dateValue}>{shortDate(r.receivedDate) || '—'}</Text>
            </View>
            {!!r.dueDate && (
              <View>
                <Text style={styles.dateLabel}>Due</Text>
                <Text style={styles.dateValue}>{shortDate(r.dueDate)}</Text>
              </View>
            )}
          </View>
        </View>
        {photoUri && !photoFailed ? (
          <Image source={{ uri: photoUri }} style={styles.thumb} resizeMode="cover" onError={() => setPhotoFailed(true)} />
        ) : photoUri ? (
          // The request HAS a photo and it would not load. Say so, rather than
          // leaving the empty square the <Image> was going to occupy: the same
          // reasoning as the noticeboard card, where a grey rectangle reads as a
          // broken app and tells the resident nothing. It is not a permanent
          // verdict: the screen clears the list on focus and on pull-to-refresh,
          // which unmounts these cards, so a fresh signed link is tried again.
          <View style={[styles.thumb, styles.thumbFailed]}>
            <Ionicons name="image-outline" size={20} color={colors.brandLight} />
            <Text style={styles.thumbFailedText} numberOfLines={2}>Photo unavailable</Text>
          </View>
        ) : null}
      </View>
    </Pressable>
  );
}

const useStyles = makeStyles(() => ({
  card: { backgroundColor: colors.card, borderRadius: radius.md, padding: spacing(4), ...shadow.card },
  // ---- Everything in this card wraps, because at 200% it has 130px --------
  // Measured at a 195px layout viewport (200% zoom of a 390px phone) with no
  // horizontal page scroll to reach anything left off the edge: 69 elements
  // clipped on this screen alone. "Request 1044" rendered as "Req…" and the
  // Created / Due pair ran off the right-hand edge, so a low-vision resident
  // could no longer tell which request was which or when it was due
  // (WCAG 1.4.4 Resize Text and 1.4.10 Reflow, both AA). A row without flexWrap
  // does not overflow visibly, it clips — the same trap PillRow exists to close.
  top: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  thumb: { width: 76, height: 76, borderRadius: radius.sm, backgroundColor: colors.brandDim, marginLeft: 12 },
  thumbFailed: { alignItems: 'center', justifyContent: 'center', gap: 2, paddingHorizontal: 4 },
  thumbFailedText: { color: colors.textDim, fontSize: fs(9), fontWeight: '600', textAlign: 'center' },
  alsoBadge: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 6, alignSelf: 'flex-start', backgroundColor: tint.teal.bg, borderRadius: radius.pill, paddingHorizontal: 8, paddingVertical: 2 },
  alsoText: { color: tint.teal.fg, fontSize: fs(11), fontWeight: '600' },
  reqNo: { flexGrow: 1, flexShrink: 1, minWidth: 0, fontSize: fs(16), fontWeight: '600', color: colors.text },
  subtitle: { color: colors.textDim, fontSize: fs(13), marginTop: 3 },
  pill: { borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 3, alignSelf: 'flex-start' },
  pillText: { fontSize: fs(11), fontWeight: '600' },
  divider: { height: 1, backgroundColor: colors.line, marginVertical: spacing(3) },
  bottom: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', justifyContent: 'space-between', rowGap: spacing(2) },
  address: { ...type.label, color: colors.text, fontWeight: '600' },
  dates: { flexDirection: 'row', flexWrap: 'wrap', gap: 18, rowGap: spacing(2), marginTop: spacing(2) },
  dateLabel: { color: colors.textDim, fontSize: fs(11), fontWeight: '600' },
  dateValue: { color: colors.text, fontSize: fs(13), marginTop: 2, fontWeight: '600' },
  sheetScrim: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'flex-end' },
  sheet: { backgroundColor: colors.white, borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, padding: spacing(4), paddingBottom: spacing(8) },
  sheetTitle: { ...type.h3, color: colors.brand, textAlign: 'center', marginBottom: spacing(3) },
  sheetRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 15, paddingHorizontal: spacing(2), borderRadius: radius.sm },
  sheetRowText: { ...type.body, color: colors.text, fontWeight: '600' },
  // Right-aligned and allowed to shrink: the notes now say why a row is off
  // rather than only what to do next, so they are long enough to crowd the
  // label on a narrow phone if they hold their full width.
  sheetNote: { marginLeft: 'auto', paddingLeft: 10, flexShrink: 1, textAlign: 'right', color: colors.textDim, fontSize: fs(11) },
  sheetCancel: { marginTop: spacing(3), paddingVertical: 14, alignItems: 'center', backgroundColor: colors.bg, borderRadius: radius.pill },
  sheetCancelText: { color: colors.textDim, fontWeight: '700' },
  /* moved from inline styles (Styling R3) */
  brandDimBg: { backgroundColor: colors.brandDim },
  pressFaded: { opacity: 0.45 },
  hspacerPx30: { width: 30 },
  pressed: { opacity: 0.92 },
  fill: { flex: 1 },
}));
