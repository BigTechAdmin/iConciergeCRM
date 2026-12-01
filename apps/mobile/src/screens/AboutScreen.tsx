import React, { useState } from 'react';
import { noTranslate } from '../i18n/noTranslate';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import Constants from 'expo-constants';
import { Ionicons } from '../components/icons';
import { colors, radius, spacing, type, makeStyles, fs } from '../theme';
import { Screen } from '../components/Screen';
import { Banner, Button } from '../components/ui';
import { FieldLabel, Select } from '../components/inputs';
import { portal } from '../api/portal';
import type { AppScreenProps } from '../navigation/types';
import { COUNCIL_NAME } from '../config';

const CATEGORIES = [
  { value: 'suggestion', label: 'Suggestion' },
  { value: 'problem', label: 'Report a problem' },
  { value: 'compliment', label: 'Compliment' },
  { value: 'other', label: 'Something else' },
];

/**
 * About — app information plus a feedback form so residents can tell the council
 * what they think of the app (a rating + a message). Reachable from the left-hand
 * menu.
 */
export function AboutScreen(_props: AppScreenProps<'About'>) {
  const styles = useStyles();
  const version = (Constants.expoConfig?.version as string) || '0.1.0';
  const [rating, setRating] = useState<number>(0);
  const [category, setCategory] = useState<string | null>('suggestion');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);

  const submit = async () => {
    setMsg(null);
    if (!message.trim()) { setMsg({ kind: 'error', text: 'Please enter your feedback.' }); return; }
    setBusy(true);
    try {
      await portal.submitFeedback({ rating: rating || null, category: category || undefined, message: message.trim(), appVersion: version });
      setMessage(''); setRating(0);
      setMsg({ kind: 'success', text: 'Thanks — your feedback has been sent to the council.' });
    } catch (e: any) { setMsg({ kind: 'error', text: e?.message || 'Could not send your feedback.' }); }
    finally { setBusy(false); }
  };

  return (
    <Screen footerNote={<Banner kind={msg?.kind || 'error'}>{msg?.text}</Banner>} title="About" footer={<Button title={busy ? 'Sending…' : 'Send feedback'} busy={busy} onPress={submit} />}>
      <View style={styles.hero}>
        <View style={styles.logo}><Ionicons name="business" size={26} color={colors.brand} /></View>
        {/* The council's OWN name. This said "Digital City Council" — the demo
            tenant — on every install of this product. See config.ts. */}
        <Text style={styles.appName} {...noTranslate()}>{COUNCIL_NAME || 'Council services'}</Text>
        <Text style={styles.appSub}>Resident App · v{version}</Text>
      </View>

      <Text style={styles.para}>
        Lodge and track service requests, book council venues, view your properties and rates, take part in community
        consultations, and manage your account — all in one place.
      </Text>


      <Text style={styles.head}>SEND US YOUR FEEDBACK</Text>
      <Text style={styles.sub}>How would you rate the app?</Text>
      <View style={styles.stars}>
        {[1, 2, 3, 4, 5].map((s) => (
          <Pressable accessibilityRole="button" key={s} hitSlop={6} style={styles.star}
            accessibilityLabel={`Rate the app ${s} out of 5`}
            // Which stars are lit was a colour and an outline-vs-solid glyph,
            // and `accessibilityState` reaches nothing on the web build, so the
            // tree carried no rating at all (WCAG 1.4.1, 4.1.2). These are
            // toggle buttons, so aria-pressed is the state that goes with the
            // role; accessibilityState stays for the native builds.
            accessibilityState={{ selected: s <= rating }}
            aria-pressed={s <= rating}
            onPress={() => setRating(s === rating ? 0 : s)}>
            <Ionicons name={s <= rating ? 'star' : 'star-outline'} size={34} color={s <= rating ? colors.accent : colors.line} style={styles.rightPx6} />
          </Pressable>
        ))}
      </View>

      <View style={styles.topBottom}>
        <FieldLabel>What's this about?</FieldLabel>
        <Select value={category} options={CATEGORIES} onChange={(v) => setCategory(v)} placeholder="Choose one" />
      </View>

      <FieldLabel required>Your feedback</FieldLabel>
      <TextInput
        // The FieldLabel above renders a <Text>, so nothing ties it to this box
        // and it announced as "edit, blank" (WCAG 4.1.2 / 3.3.2).
        accessibilityLabel="Your feedback, required"
        value={message}
        onChangeText={setMessage}
        placeholder="Tell us what you think, or what we could do better…"
        placeholderTextColor={colors.textDim}
        style={styles.input}
        multiline
        numberOfLines={5}
      />
    </Screen>
  );
}

const useStyles = makeStyles(() => ({
  hero: { alignItems: 'center', marginBottom: spacing(4) },
  logo: { width: 64, height: 64, borderRadius: 32, backgroundColor: colors.brandDim, alignItems: 'center', justifyContent: 'center', marginBottom: spacing(2) },
  appName: { ...(type.h2 as any), color: colors.brand },
  appSub: { color: colors.textDim, fontSize: fs(13), marginTop: 2 },
  para: { color: colors.text, fontSize: fs(14), lineHeight: 21, marginBottom: spacing(4) },
  head: { ...(type.label as any), color: colors.brand, letterSpacing: 0.6, marginBottom: spacing(2), marginTop: spacing(2) },
  sub: { color: colors.textDim, fontSize: fs(13), marginBottom: spacing(2) },
  stars: { flexDirection: 'row', alignItems: 'center' },
  /* 44 BY 44 PER STAR. The glyph is 34 pixels and hitSlop={6} made up the rest,
     which react-native-web ignores: on the resident's phone five stars sat 34
     pixels apart and the one they meant was a guess. */
  star: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  input: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white, borderRadius: radius.sm, paddingHorizontal: 14, paddingVertical: 13, fontSize: fs(16), color: colors.text, minHeight: 120, textAlignVertical: 'top', marginTop: 8 },
  /* moved from inline styles (Styling R3) */
  rightPx6: { marginRight: 6 },
  topBottom: { marginTop: spacing(3), marginBottom: spacing(4) },
}));
