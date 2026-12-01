import React, { useCallback, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, spacing, type, makeStyles, fs } from '../theme';
import { Banner, Button, Card, Loading } from '../components/ui';
import { FieldLabel } from '../components/inputs';
import { Screen } from '../components/Screen';
import { portal } from '../api/portal';
import { ServiceRequestDetail } from '../api/types';
import { shortDate } from '../util/format';
import type { AppScreenProps } from '../navigation/types';

export function RateRequestScreen({ route, navigation }: AppScreenProps<'RateRequest'>) {
  const styles = useStyles();
  const { id } = route.params;
  const [d, setD] = useState<ServiceRequestDetail | null>(null);
  const [service, setService] = useState<number | null>(null);
  const [app, setApp] = useState<number | null>(null);
  const [comment, setComment] = useState('');
  const [contact, setContact] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try { setD(await portal.serviceRequest(id)); } catch (e: any) { setError(e?.message || 'Could not load this request.'); }
  }, [id]);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  const submit = async () => {
    setError(null);
    if (service === null) return setError('Please score how satisfied you are with the service.');
    if (app === null) return setError('Please score how easy the app is to use.');
    if (!comment.trim()) return setError('Please add a comment about your scores.');
    setBusy(true);
    try {
      await portal.feedbackServiceRequest(id, { service, app, comment: comment.trim(), contact });
      navigation.goBack();
    } catch (e: any) {
      setError(e?.message || 'Could not submit your feedback.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen footerNote={<Banner kind="error">{error}</Banner>}
      title="Service Request Rating"
      footer={
        <View style={styles.rowGap}>
          <Button title="Cancel" variant="ghost" onPress={() => navigation.goBack()} style={styles.fill} />
          {/* There is nothing to rate until the request has loaded. The button
              used to stay live over a screen that had failed to load, so a tap
              answered a load failure with "Please score how satisfied you are
              with the service" — about a form that was never drawn. */}
          <Button title="Continue" onPress={submit} busy={busy} disabled={!d} style={styles.flex1_3} />
        </View>
      }
    >

      {/* Spin only while there is still something to wait for. On a failed load
          the spinner used to keep turning underneath the error message with no
          way forward — the same shape of bug the venue wizard had. */}
      {!d && !error ? (
        <Loading label="Loading…" />
      ) : !d ? (
        <Button title="Try again" variant="ghost" onPress={() => { setError(null); load(); }} />
      ) : (
        <>
          <Card>
            <Text style={styles.reqTitle}>{d.referenceNumber} — {d.type}</Text>
            <View style={styles.dates}>
              <Meta label="Received" value={shortDate(d.receivedDate)} />
              {!!d.dueDate && <Meta label="Due" value={shortDate(d.dueDate)} />}
              {!!d.finalisedDate && <Meta label="Finalised" value={shortDate(d.finalisedDate)} />}
            </View>
            {!!(d.property || d.location) && <Text style={styles.loc}>{d.property || d.location}</Text>}
          </Card>

          <View style={styles.spacer3} />
          <FieldLabel required>How satisfied are you with the service provided?</FieldLabel>
          <Scale label="How satisfied are you with the service provided?" value={service} onChange={setService} />

          <View style={styles.spacer4} />
          <FieldLabel required>Do you find the council app easy to use?</FieldLabel>
          <Scale label="Do you find the council app easy to use?" value={app} onChange={setApp} />

          <View style={styles.spacer4} />
          <FieldLabel required>Comments — why did you give these scores?</FieldLabel>
          <TextInput
            value={comment}
            onChangeText={setComment}
            placeholder="Please include how we could have made it easier…"
            placeholderTextColor={colors.textDim}
            // The FieldLabel above renders a <Text>, so nothing ties it to this
            // box and it announced as "edit, blank" (WCAG 4.1.2 / 3.3.2).
            accessibilityLabel="Comments, why did you give these scores?, required"
            multiline
            style={styles.textarea}
          />

          <View style={styles.spacer4} />
          <FieldLabel>Would you like to be contacted about the feedback?</FieldLabel>
          {/* Yes and No are one answer, not two buttons: which one is chosen was
              a background colour and nothing else (WCAG 1.4.1, 4.1.2). */}
          <View style={styles.yesno} accessibilityRole="radiogroup" accessibilityLabel="Would you like to be contacted about the feedback?">
            <Pressable accessibilityRole="radio" accessibilityLabel="Yes" accessibilityState={{ checked: contact }} aria-checked={contact} style={[styles.yn, contact && styles.ynOn]} onPress={() => setContact(true)}>
              <Text style={[styles.ynText, contact && styles.ynTextOn]}>Yes</Text>
            </Pressable>
            <Pressable accessibilityRole="radio" accessibilityLabel="No" accessibilityState={{ checked: !contact }} aria-checked={!contact} style={[styles.yn, !contact && styles.ynOn]} onPress={() => setContact(false)}>
              <Text style={[styles.ynText, !contact && styles.ynTextOn]}>No</Text>
            </Pressable>
          </View>
        </>
      )}
    </Screen>
  );
}

/**
 * The 0 to 10 satisfaction scale.
 *
 * It rendered as eleven buttons named "0" to "10", twice on this screen, with
 * nothing saying which question either row belonged to and nothing saying which
 * number was chosen: the score was a purple circle, i.e. colour alone (WCAG
 * 1.4.1), and React Native Web 0.19 maps no part of accessibilityState, so the
 * accessibility tree carried no selection at all (WCAG 4.1.2). Twenty-two
 * anonymous buttons in a row is also a poor thing to arrow through.
 *
 * One score is chosen out of eleven, so it is a named radio group. The ends of
 * the scale ("Poor", "Excellent") only exist as captions underneath, so each
 * number says which end it is at rather than leaving that to position.
 */
function Scale({ value, onChange, label }: { value: number | null; onChange: (v: number) => void; label: string }) {
  const styles = useStyles();
  return (
    <View>
      <View style={styles.scale} accessibilityRole="radiogroup" accessibilityLabel={label}>
        {Array.from({ length: 11 }, (_, i) => i).map((i) => {
          const on = value === i;
          const end = i === 0 ? ', poor' : i === 10 ? ', excellent' : '';
          return (
            <Pressable accessibilityRole="radio" key={i} onPress={() => onChange(i)}
              accessibilityLabel={`${i} out of 10${end}`}
              accessibilityState={{ checked: on }}
              aria-checked={on}
              style={[styles.dot, on && styles.dotOn]}>
              <Text style={[styles.dotText, on && styles.dotTextOn]}>{i}</Text>
            </Pressable>
          );
        })}
      </View>
      <View style={styles.scaleEnds}>
        <Text style={styles.end}>Poor</Text>
        <Text style={styles.end}>Excellent</Text>
      </View>
    </View>
  );
}

function Meta({ label, value }: { label: string; value: string }) {
  const styles = useStyles();
  return (
    <View style={styles.rightPx22}>
      <Text style={styles.metaLabel}>{label}</Text>
      <Text style={styles.metaValue}>{value || '—'}</Text>
    </View>
  );
}

const useStyles = makeStyles(() => ({
  reqTitle: { ...type.h3, color: colors.text },
  dates: { flexDirection: 'row', marginTop: spacing(3) },
  metaLabel: { color: colors.textDim, fontSize: fs(11), fontWeight: '700' },
  metaValue: { color: colors.text, fontSize: fs(13), marginTop: 2, fontWeight: '600' },
  loc: { color: colors.text, marginTop: spacing(3), fontWeight: '600' },
  scale: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  dot: { width: 30, height: 30, borderRadius: 15, borderWidth: 1, borderColor: colors.brandLight, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.white },
  dotOn: { backgroundColor: colors.brand, borderColor: colors.brand },
  dotText: { color: colors.brand, fontWeight: '700', fontSize: fs(13) },
  dotTextOn: { color: colors.onBrand },
  scaleEnds: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 6 },
  end: { color: colors.textDim, fontSize: fs(12) },
  textarea: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white, borderRadius: radius.sm, paddingHorizontal: 14, paddingVertical: 12, fontSize: fs(16), color: colors.text, minHeight: 90, textAlignVertical: 'top' },
  yesno: { flexDirection: 'row', borderWidth: 1, borderColor: colors.brand, borderRadius: radius.sm, overflow: 'hidden', alignSelf: 'flex-start' },
  yn: { paddingHorizontal: 26, paddingVertical: 10, backgroundColor: colors.white },
  ynOn: { backgroundColor: colors.brand },
  ynText: { color: colors.brand, fontWeight: '700' },
  ynTextOn: { color: colors.onBrand },
  /* moved from inline styles (Styling R3) */
  rowGap: { flexDirection: 'row', gap: 10 },
  fill: { flex: 1 },
  flex1_3: { flex: 1.3 },
  spacer3: { height: spacing(3) },
  spacer4: { height: spacing(4) },
  rightPx22: { marginRight: 22 },
}));
