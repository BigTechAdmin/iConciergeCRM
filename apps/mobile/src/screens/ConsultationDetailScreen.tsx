import React, { useCallback, useState } from 'react';
import { Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '../components/icons';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, shadow, spacing, tint, type, makeStyles } from '../theme';
import { Banner, Button, Card, Field, Loading, SectionTitle, StatusPill } from '../components/ui';
import { Screen } from '../components/Screen';
import { portal } from '../api/portal';
import { shortDate } from '../util/format';
import type { AppScreenProps } from '../navigation/types';

const stripHtml = (s?: string) => (s || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

/** A consultation "project hub": content, key dates, library, feedback tools
 *  (surveys), moderated comments and a subscribe control. */
export function ConsultationDetailScreen({ route, navigation }: AppScreenProps<'ConsultationDetail'>) {
  const styles = useStyles();
  const { id } = route.params;
  const [p, setP] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [subscribed, setSubscribed] = useState(false);

  const load = useCallback(async () => {
    try {
      setError(null);
      const d = await portal.consultation(id);
      setP(d);
      // Take the subscription state from the server rather than assuming
      // "not subscribed". Assuming it meant the button read "Subscribe to
      // updates" to someone already subscribed, and their next tap — which
      // sends the OPPOSITE of what the button currently shows — quietly
      // unsubscribed them while telling them they had just signed up.
      setSubscribed(d.subscribed === true);
      portal.consultationView(d.id).catch(() => {});
    } catch (e: any) { setError(e?.message || 'Could not load this consultation.'); }
  }, [id]);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const onRefresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };

  async function subscribe() {
    setBusy(true);
    try { await portal.consultationSubscribe(p.id, !subscribed); setSubscribed((s) => !s); setNotice(!subscribed ? 'You’ll receive updates about this consultation.' : 'You’ve unsubscribed.'); }
    catch (e: any) { setError(e?.message || 'Could not update your subscription.'); } finally { setBusy(false); }
  }
  async function postComment() {
    if (!comment.trim()) return;
    setBusy(true);
    try { await portal.consultationComment(p.id, comment.trim()); setComment(''); setNotice('Thanks — your comment has been submitted for moderation.'); }
    catch (e: any) { setError(e?.message || 'Could not post your comment.'); } finally { setBusy(false); }
  }

  if (!p) {
    return <Screen title={route.params.title || 'Consultation'}><><Banner kind="error">{error}</Banner>{!error && <Loading label="Loading…" />}</></Screen>;
  }
  const closed = !p.canParticipate;
  return (
    <Screen title={p.title} refreshing={refreshing} onRefresh={onRefresh}>
      <View style={styles.rowCentredGap}>
        <StatusPill label={closed ? 'CLOSED' : 'OPEN FOR FEEDBACK'} color={closed ? colors.warn : colors.success} />
        {!!p.category && <Text style={styles.meta}>{p.category}</Text>}
        {!!p.closesAt && <Text style={styles.meta}>· Closes {shortDate(p.closesAt)}</Text>}
      </View>
      <Banner kind="success">{notice}</Banner>
      <Banner kind="error">{error}</Banner>

      {!!p.summary && <Text style={styles.summary}>{p.summary}</Text>}
      {!!p.body && <Text style={styles.body}>{stripHtml(p.body)}</Text>}

      {closed && <Banner kind="info">This consultation is closed. Thank you to everyone who took part — you can still read the information below.</Banner>}

      {/* Feedback tools. "Open for feedback" at the top of the page has to be
          answered by a way to give it right underneath (the November testing
          list): a consultation with no survey used to keep its only feedback
          box, the comment, at the very bottom, below the documents and the key
          dates, where testers did not find it. */}
      {(!closed || (p.surveys || []).length > 0) && <SectionTitle>Have your say</SectionTitle>}
      {!closed && (
        <Card style={styles.bottom3}>
          <Field label="Your feedback" placeholder="Share your thoughts…" value={comment} onChangeText={setComment} multiline />
          <Text style={styles.cardSub}>Comments are checked by a moderator before they appear in the discussion below.</Text>
          <Button title="Send my feedback" busy={busy} disabled={!comment.trim()} onPress={postComment} style={styles.top2} />
        </Card>
      )}
      {(p.surveys || []).length > 0 && <>
        {p.surveys.map((s: any) => (
          <Card key={s.id} style={styles.bottom3}>
            <Text style={styles.cardTitle}>{s.name}</Text>
            {!!s.introMessage && <Text style={styles.cardSub}>{s.introMessage}</Text>}
            <Text style={styles.cardSub}>{(s.questions || []).length} question(s)</Text>
            {/* A survey they have already answered says so. One response is
                kept per person — a second replaces the first — so inviting
                them to "Start survey" again offered to overwrite an answer
                they had no idea was already recorded. */}
            {s.responded && <Text style={[styles.cardSub, styles.successTopBold]}>✓ You have already responded</Text>}
            {!closed
              ? <Button
                  title={s.responded ? 'Change my response' : 'Start survey'}
                  variant={s.responded ? 'ghost' : 'primary'}
                  /* The resident's own previous answers travel with them, so
                     "Change my response" opens the response they are changing
                     instead of a blank form that would quietly replace it. The
                     server may hang them off the survey or off the consultation,
                     so both are offered and the survey screen takes whichever
                     it finds — and copes with neither. */
                  onPress={() => navigation.navigate('ConsultationSurvey', {
                    survey: s,
                    projectTitle: p.title,
                    demographics: p.collectDemographics,
                    myAnswers: s.myAnswers ?? p.myAnswers ?? null,
                  })}
                  style={styles.top3}
                />
              : <Text style={[styles.cardSub, styles.top2]}>Submissions are closed.</Text>}
          </Card>
        ))}
      </>}

      {/* Key dates */}
      {(p.keyDates || []).length > 0 && <>
        <SectionTitle>Key dates</SectionTitle>
        <Card style={styles.bottom3}>
          {p.keyDates.map((d: any, i: number) => (
            <View key={d.id} style={[styles.dateRow, i > 0 && styles.ruled]}>
              <View style={styles.fill}><Text style={styles.dateLabel}>{d.label}</Text>{!!d.description && <Text style={styles.cardSub}>{d.description}</Text>}</View>
              <Text style={styles.dateVal}>{shortDate(d.date)}</Text>
            </View>
          ))}
        </Card>
      </>}

      {/* Library */}
      {(p.library || []).length > 0 && <>
        <SectionTitle>Documents &amp; links</SectionTitle>
        <Card style={styles.bottom3}>
          {p.library.map((it: any, i: number) => (
            <Pressable accessibilityRole="button" key={it.id} onPress={() => it.url && Linking.openURL(it.url)}
              style={[styles.libRow, i > 0 && styles.ruled]}>
              <Ionicons name={it.kind === 'image' ? 'image-outline' : it.kind === 'rss' ? 'radio-outline' : it.kind === 'link' ? 'link-outline' : 'document-outline'} size={20} color={colors.brand} />
              <View style={styles.fill}><Text style={styles.libTitle}>{it.title}</Text>{!!it.description && <Text style={styles.cardSub}>{it.description}</Text>}</View>
              <Ionicons name="open-outline" size={18} color={colors.textDim} />
            </Pressable>
          ))}
        </Card>
      </>}

      {/* Subscribe */}
      <Button title={subscribed ? '✓ Subscribed to updates' : 'Subscribe to updates'} variant={subscribed ? 'ghost' : 'primary'} busy={busy} onPress={subscribe} style={styles.bottom4} />

      {/* Discussion */}
      <SectionTitle>Discussion</SectionTitle>
      {(p.comments || []).length === 0
        ? <Text style={styles.cardSub}>No comments yet.</Text>
        : p.comments.map((c: any, i: number) => (
          <Card key={i} style={styles.bottom2}>
            <Text style={styles.commentMeta}>{c.participant || 'community member'} · {shortDate(c.createdAt)}</Text>
            <Text style={styles.body}>{c.body}</Text>
          </Card>
        ))}
    </Screen>
  );
}

const useStyles = makeStyles(() => ({
  meta: { ...type.small, color: colors.textDim },
  summary: { ...type.body, color: colors.text, fontWeight: '600', marginBottom: spacing(2), lineHeight: 21 },
  body: { ...type.body, color: colors.text, lineHeight: 21 },
  cardTitle: { ...type.h3, color: colors.text },
  cardSub: { ...type.small, color: colors.textDim, marginTop: 2 },
  dateRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: spacing(3), gap: 10 },
  dateLabel: { ...type.label, color: colors.text },
  dateVal: { ...type.small, color: colors.brand, fontWeight: '600' },
  libRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: spacing(3) },
  libTitle: { ...type.label, color: colors.text },
  commentMeta: { ...type.small, color: colors.textDim, marginBottom: 4 },
  /* moved from inline styles (Styling R3) */
  rowCentredGap: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: spacing(3) },
  bottom3: { marginBottom: spacing(3) },
  top2: { marginTop: spacing(2) },
  successTopBold: { marginTop: spacing(2), color: colors.success, fontWeight: '700' },
  top3: { marginTop: spacing(3) },
  ruled: { borderTopWidth: 1, borderTopColor: colors.line },
  fill: { flex: 1 },
  bottom4: { marginBottom: spacing(4) },
  bottom2: { marginBottom: spacing(2) },
}));
