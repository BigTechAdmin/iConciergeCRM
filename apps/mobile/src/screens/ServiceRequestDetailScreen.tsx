import React, { useCallback, useState } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '../components/icons';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, shadow, spacing, statusPill, tint, type, makeStyles, fs } from '../theme';
import { Banner, Button, Loading } from '../components/ui';
import { Screen } from '../components/Screen';
import { portal } from '../api/portal';
import { ServiceRequestDetail, TimelineEntry } from '../api/types';
import { shortDate } from '../util/format';
import type { AppScreenProps } from '../navigation/types';

/**
 * One request, in full: status, dates, the reported photo, the intake answers
 * and the timeline of status changes and comments.
 *
 * Serves BOTH resident service requests and councillor requests. They are the
 * same record with a different type kind, so they earn the same detail screen —
 * duplicating it would mean two places to fix every future change, and the
 * councillor version quietly falling behind. The route name selects which API to
 * read and which actions to offer; everything else is shared.
 */
export function ServiceRequestDetailScreen({ route, navigation }: AppScreenProps<'ServiceRequestDetail'> | AppScreenProps<'CouncillorRequestDetail'>) {
  const styles = useStyles();
  const { id, reference } = route.params;
  const councillor = route.name === 'CouncillorRequestDetail';
  const nav = navigation as any;
  const [d, setD] = useState<ServiceRequestDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Reset on every load, so re-opening the request genuinely retries a photo
  // whose signed link had expired rather than remembering the failure.
  /* Keyed by index, not a single boolean. A report carries up to five
     photographs, and one shared flag meant a single picture that would not load
     replaced all five with the same apology — which reads as "we lost your
     photos" rather than as "one of these did not load". */
  const [photoFailed, setPhotoFailed] = useState<Record<number, boolean>>({});

  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try { setError(null); setPhotoFailed({}); setD(await (councillor ? portal.councillorRequest(id) : portal.serviceRequest(id))); }
    catch (e: any) { setError(e?.message || 'Could not load this request.'); }
  }, [id, councillor]);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  const deleteDraft = async () => {
    setBusy(true);
    try { await (councillor ? portal.deleteCouncillorRequest(id) : portal.deleteServiceRequest(id)); navigation.goBack(); }
    catch (e: any) { setError(e?.message || 'Could not delete this draft.'); setBusy(false); }
  };

  const pill = d ? statusPill(d) : null;
  // Whichever kind of request this is, the server hands back a path to its own
  // photo route — the resident one or the councillor one — so the screen joins
  // it and needs to know nothing about which. A corroborated request carries no
  // link at all, which is the privacy boundary and not an omission.
  /* EVERY photograph, not just the first. A report carries up to five now, and
     the resident is usually sending a close-up plus a wide shot: showing one of
     them back makes the app look as though the others were not received.

     `photoUrls` is preferred and `photoUrl` is the fallback, because a PWA's
     service worker can serve a resident a cached bundle for days and the
     server still answers both. */
  const photoUris = ((d?.photoUrls && d.photoUrls.length ? d.photoUrls : (d?.photoUrl ? [d.photoUrl] : [])) || [])
    .map((u) => portal.requestPhotoUri(u));
  /* The privacy-safe stand-in for an address the resident may not be shown. It
   * is on the wire for every de-identified request (see sr.service.ts
   * `deidentifyForeignRow`) and is now declared on the shared ServiceRequest
   * type, which ServiceRequestDetail extends, so it is read straight off the
   * record. */
  const locationLabel = d?.locationLabel || null;

  return (
    <Screen
      title={councillor ? 'Councillor Request' : 'Service Request'}
      footer={d ? (
        <View style={styles.rowGap}>
          {d.isDraft && <Button title="Edit draft" onPress={() => nav.navigate(councillor ? 'NewCouncillorRequest' : 'NewServiceRequest', { draftId: id })} style={styles.fill} />}
          {d.isDraft && <Button title={busy ? 'Deleting…' : 'Delete'} variant="danger" busy={busy} onPress={deleteDraft} style={styles.fill} />}
          {d.canComment && <Button title="Comment" variant="ghost" onPress={() => nav.navigate('AddComment', { id, reference, councillor })} style={styles.fill} />}
          {/* Satisfaction rating is a resident-service measure; a councillor
              rating their own request to the organisation would be noise in it. */}
          {/* Once they have rated, the button offers to CHANGE that rating
              rather than asking again as if the first one had not registered —
              a second submission replaces the first. */}
          {d.canRate && !councillor && <Button title={d.rated ? 'Update my feedback' : 'Feedback & Rate'} variant={d.rated ? 'ghost' : 'primary'} onPress={() => nav.navigate('RateRequest', { id, reference })} style={styles.flex1_3} />}
        </View>
      ) : undefined}
    >
      <Banner kind="error">{error}</Banner>
      {!d && !error ? (
        <Loading label="Loading…" />
      ) : d ? (
        <>
          <View style={styles.headRow}>
            <Text style={styles.reqNo}>Request {d.referenceNumber}</Text>
            {pill && <View style={[styles.pill, { backgroundColor: pill.bg }]}><Text style={[styles.pillText, { color: pill.fg }]}>{pill.label}</Text></View>}
          </View>
          <Text style={styles.typeName}>{d.type}</Text>

          {/* A request the resident did NOT lodge — they added their report to
              somebody else's through the duplicate check.
              The server strips it back to the public facts of the incident: no
              photo, no intake answers, no comment button, and nothing that
              would identify the person who reported it first. That is a
              deliberate privacy boundary, but the screen said nothing about it,
              so what the resident saw was a request with its photo, its answers
              and its actions all simply missing — which reads as a broken
              record rather than as their own report being counted. The list
              card has had the right words all along ("You linked your report to
              this"); the detail screen now says them too, and explains what is
              absent and why. */}
          {d.corroborated && (
            <View style={styles.linkedBox}>
              <View style={styles.linkedHead}>
                <Ionicons name="link" size={14} color={tint.teal.fg} />
                <Text style={styles.linkedTitle}>You linked your report to this</Text>
              </View>
              <Text style={styles.linkedBody}>
                Somebody reported this first and you told the council it was affecting you too, so it’s being tracked as
                one job. You can follow how it’s going here. What the person who lodged it wrote, any photo they sent
                and anything that would identify them stays private to them — which is why there’s nothing to add to
                this one. If you have something more to tell the council, lodge your own report.
              </Text>
            </View>
          )}

          <View style={styles.dates}>
            <DateCol label="RECEIVED" value={shortDate(d.receivedDate)} />
            {!!d.dueDate && !d.finalisedDate && <DateCol label="DUE" value={shortDate(d.dueDate)} />}
            {!!d.finalisedDate && <DateCol label="FINALISED" value={shortDate(d.finalisedDate)} />}
          </View>

          <View style={styles.divider} />

          {/* The LOCATION block, and the one case where it has to read a third
              field to exist at all.
              On a request the resident only LINKED their report to, the server
              deliberately nulls `property` and `location` (it is another
              household's address) and supplies "At this location" or "Nearby"
              in `locationLabel` instead. Reading only the first two meant the
              block was omitted outright on exactly those requests, so the
              screen that already has to explain a missing photo and missing
              answers was also silently missing its address line. The privacy
              boundary is kept either way; this is the difference between
              keeping it and looking broken. */}
          {!!(d.property || d.location || locationLabel) && (
            <>
              <Text style={styles.kLabel}>LOCATION</Text>
              <Text style={styles.kValue}>{d.property || d.location || locationLabel}</Text>
            </>
          )}

          {/* The reported photo.
              It used to arrive inlined in this response as a base64 data URL —
              roughly 5.4 MB of JSON for a 4 MB photo, on a phone, to draw one
              picture. It now comes as a short-lived signed link that the <Image>
              fetches for itself: no Authorization header (an <Image> cannot send
              one), the browser's own caching, and a response that is text again.
              The link is a PATH — joined to the API base, or it resolves against
              the app's own static server and quietly yields an HTML page.
              Same three states as the list card, for the same reason: a picture
              that will not load must say so rather than leave a grey rectangle
              that reads as a broken app. */}
          {/* Failure is tracked PER PHOTOGRAPH, by index. One shared flag meant
              a single picture that would not load replaced all five with the
              same apology, which reads as "we lost your photos" rather than as
              "one of these did not load". */}
          {photoUris.map((uri, i) => (
            <View key={uri} style={i > 0 ? styles.top2 : undefined}>
              {!photoFailed[i] ? (
                <Image
                  source={{ uri }}
                  accessibilityLabel={photoUris.length > 1 ? `Photo ${i + 1} of ${photoUris.length} on this report` : 'The photo on this report'}
                  style={styles.photo}
                  resizeMode="cover"
                  onError={() => setPhotoFailed((prev) => ({ ...prev, [i]: true }))}
                />
              ) : (
                <View style={[styles.photo, styles.photoFailed]}>
                  <Ionicons name="image-outline" size={28} color={colors.brandLight} />
                  <Text style={styles.photoFailedText}>
                    {photoUris.length > 1 ? `Photo ${i + 1} could not be loaded` : 'That photo could not be loaded'} — reopen this request to try again.
                  </Text>
                </View>
              )}
            </View>
          ))}

          {!!d.description && (
            <>
              <Text style={[styles.kLabel, styles.top4]}>DESCRIPTION</Text>
              <Text style={styles.body}>{d.description}</Text>
            </>
          )}

          {(d.intake || []).map((f, i) => (
            <View key={i} style={styles.top3}>
              <Text style={styles.intakeLabel}>{f.label}:</Text>
              <Text style={styles.body}>{f.value}</Text>
            </View>
          ))}

          {!!d.timeline?.length && (
            <>
              <Text style={[styles.kLabel, styles.textTopBottom]}>HISTORY</Text>
              {d.timeline.map((t, i) => <TimelineCard key={i} t={t} />)}
            </>
          )}
        </>
      ) : null}
    </Screen>
  );
}

function DateCol({ label, value }: { label: string; value: string }) {
  const styles = useStyles();
  return (
    <View style={styles.rightPx28}>
      <Text style={styles.dateLabel}>{label}</Text>
      <Text style={styles.dateValue}>{value || '—'}</Text>
    </View>
  );
}

function TimelineCard({ t }: { t: TimelineEntry }) {
  const styles = useStyles();
  const council = t.authorKind === 'council';
  return (
    <View style={[styles.tl, { backgroundColor: council ? tint.blue.bg : colors.brandChip }]}>
      <View style={styles.tlHead}>
        <Ionicons name={council ? 'business' : 'person'} size={16} color={council ? tint.blue.fg : colors.brand} />
        <Text style={[styles.tlAuthor, { color: council ? tint.blue.fg : colors.brand }]} numberOfLines={1}>{t.author}</Text>
        <Text style={styles.tlTime}>{shortDate(t.at)}</Text>
      </View>
      {!!t.body && <Text style={styles.tlBody}>{t.body}</Text>}
      {!!t.image && <Image source={{ uri: t.image }} style={styles.tlImage} resizeMode="cover" />}
    </View>
  );
}

const useStyles = makeStyles(() => ({
  headRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  reqNo: { ...type.h2, color: colors.brand },
  pill: { borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 4 },
  pillText: { fontSize: fs(11), fontWeight: '800' },
  typeName: { ...type.h3, color: colors.brand, marginTop: 4 },
  dates: { flexDirection: 'row', marginTop: spacing(3) },
  dateLabel: { color: colors.textDim, fontSize: fs(10), fontWeight: '700', letterSpacing: 0.5 },
  dateValue: { color: colors.text, fontSize: fs(14), marginTop: 2, fontWeight: '600' },
  divider: { height: 1, backgroundColor: colors.line, marginVertical: spacing(3) },
  kLabel: { color: colors.textDim, fontSize: fs(11), fontWeight: '700', letterSpacing: 0.5 },
  kValue: { color: colors.text, fontSize: fs(15), marginTop: 3, fontWeight: '600' },
  body: { color: colors.text, fontSize: fs(15), marginTop: 3, lineHeight: 21 },
  intakeLabel: { color: colors.text, fontWeight: '700', fontSize: fs(13) },
  photo: { width: '100%', height: 220, borderRadius: radius.md, backgroundColor: colors.brandDim, marginTop: spacing(3) },
  photoFailed: { alignItems: 'center', justifyContent: 'center', gap: 8, paddingHorizontal: spacing(6) },
  photoFailedText: { color: colors.textDim, fontSize: fs(13), fontWeight: '600', textAlign: 'center' },
  tl: { borderRadius: radius.md, padding: spacing(3), marginBottom: spacing(3) },
  tlHead: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  tlAuthor: { fontWeight: '700', fontSize: fs(13), flex: 1 },
  tlTime: { color: colors.textDim, fontSize: fs(11) },
  tlBody: { color: colors.text, fontSize: fs(14), marginTop: 6, lineHeight: 20 },
  tlImage: { width: '100%', height: 160, borderRadius: radius.sm, marginTop: spacing(2), backgroundColor: colors.white },
  linkedBox: { backgroundColor: tint.teal.bg, borderRadius: radius.md, padding: spacing(3), marginTop: spacing(3) },
  linkedHead: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  linkedTitle: { color: tint.teal.fg, fontWeight: '700', fontSize: fs(13) },
  linkedBody: { color: colors.text, fontSize: fs(13), lineHeight: 19, marginTop: 6 },
  /* moved from inline styles (Styling R3) */
  rowGap: { flexDirection: 'row', gap: 10 },
  fill: { flex: 1 },
  flex1_3: { flex: 1.3 },
  top2: { marginTop: spacing(2) },
  top4: { marginTop: spacing(4) },
  top3: { marginTop: spacing(3) },
  textTopBottom: { marginTop: spacing(5), marginBottom: spacing(2) },
  rightPx28: { marginRight: 28 },
}));
