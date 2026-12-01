import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, radius, spacing, type, makeStyles, fs } from '../theme';
import { Banner, Button, Card, Field, Lede, SectionTitle } from '../components/ui';
import { Select, CheckRow } from '../components/inputs';
import { Screen } from '../components/Screen';
import { portal } from '../api/portal';
import type { AppScreenProps } from '../navigation/types';

const AGE_BANDS = ['Under 18', '18-24', '25-34', '35-44', '45-54', '55-64', '65+'];
const GENDERS = ['Female', 'Male', 'Non-binary', 'Prefer not to say'];

/**
 * Fill in and submit a consultation survey (register-to-have-your-say).
 *
 * Only one response per person is kept — a second submission REPLACES the
 * first. That makes pre-filling a previous response a correctness matter
 * rather than a nicety: this screen used to open with `answers = {}` even when
 * the button that opened it said "Change my response". A resident changing one
 * answer had to retype every other one from memory; any required question they
 * did not re-answer stopped them submitting at all; and anything they left
 * blank was silently dropped from the stored response. "Change" has to mean
 * change, not start again.
 *
 * The previous answers come from the consultation detail (ConsultationDetail
 * passes them through). They may be absent — a first-time respondent, or a
 * server not returning them — and then this behaves exactly as it did: an
 * empty form.
 */
export function ConsultationSurveyScreen({ route, navigation }: AppScreenProps<'ConsultationSurvey'>) {
  const styles = useStyles();
  const { survey, projectTitle, demographics = {} } = route.params;
  const questions: any[] = survey.questions || [];

  /**
   * The resident's previous answers, in the shape this screen's inputs read: a
   * `multi` question holds an array of chosen options, everything else holds a
   * string. The server keeps multi answers in a jsonb array and the rest as
   * text, so this is mostly guarding the edges — a single stored value where an
   * array is expected, or a number where a string is.
   */
  const previousAnswers = (): Record<string, any> => {
    const src = (route.params as any).myAnswers ?? (survey as any).myAnswers ?? null;
    if (!src || typeof src !== 'object') return {};
    const out: Record<string, any> = {};
    for (const q of questions) {
      const v = src[q.id];
      if (v == null || v === '') continue;
      if (q.qtype === 'multi') out[q.id] = Array.isArray(v) ? v.map(String) : [String(v)];
      else out[q.id] = Array.isArray(v) ? String(v[0] ?? '') : String(v);
    }
    return out;
  };

  // Seeded once, on mount, and deliberately NOT re-synced by an effect: the
  // resident is editing these answers now, and a later render must never
  // overwrite what they have just typed with what they said last time.
  const [answers, setAnswers] = useState<Record<string, any>>(previousAnswers);
  const prefilled = Object.keys(answers).length > 0;
  const [demo, setDemo] = useState<Record<string, any>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  const set = (qid: string, v: any) => setAnswers((a) => ({ ...a, [qid]: v }));
  const toggleMulti = (qid: string, opt: string) => setAnswers((a) => {
    const cur: string[] = Array.isArray(a[qid]) ? a[qid] : [];
    return { ...a, [qid]: cur.includes(opt) ? cur.filter((x) => x !== opt) : [...cur, opt] };
  });

  async function submit() {
    // client-side required check
    for (const q of questions) {
      if (q.isRequired) {
        const v = answers[q.id];
        const empty = v == null || v === '' || (Array.isArray(v) && v.length === 0);
        if (empty) { setError('Please answer all required questions.'); return; }
      }
    }
    setBusy(true); setError(null);
    try {
      await portal.submitSurvey(survey.id, { answers, demographics: demo });
      setDone(true);
    } catch (e: any) { setError(e?.message || 'Could not submit your response.'); } finally { setBusy(false); }
  }

  if (done) {
    return (
      <Screen title="Thank you">
        <Card>
          <Text style={styles.thanksTitle}>Thank you</Text>
          <Text style={styles.thanksBody}>{survey.thanksMessage || 'Your response has been recorded.'}</Text>
          <Button title="Back to consultation" onPress={() => navigation.goBack()} style={styles.top4} />
        </Card>
      </Screen>
    );
  }

  return (
    <Screen title={survey.name || 'Survey'}>
      {!!projectTitle && <Text style={styles.project}>{projectTitle}</Text>}
      {!!survey.introMessage && <Lede>{survey.introMessage}</Lede>}
      {/* Only one response per person is kept, so someone coming back is
          replacing what they said rather than adding to it. Say so, because the
          server does it either way. */}
      {survey.responded && (
        <Banner kind="info">
          {prefilled
            ? 'Your previous answers are filled in below. Change whatever you’d like and send it again — the new version replaces the old one.'
            : 'You have already responded to this survey. Sending it again replaces your previous answers.'}
        </Banner>
      )}
      <Banner kind="error">{error}</Banner>

      {questions.map((q) => (
        <Card key={q.id} style={styles.bottom3}>
          <Text style={styles.q}>{q.prompt}{q.isRequired ? <Text style={styles.danger}> *</Text> : null}</Text>
          {!!q.helpText && <Text style={styles.help}>{q.helpText}</Text>}

          {/* One answer out of several, and which one was chosen was a border
              and a background tint: colour alone (WCAG 1.4.1), with nothing in
              the accessibility tree, because React Native Web 0.19 maps no part
              of accessibilityState (WCAG 4.1.2). */}
          {q.qtype === 'single' && (
            <View accessibilityRole="radiogroup" accessibilityLabel={q.prompt}>
              {(q.options || []).map((o: string) => (
                <Pressable accessibilityRole="radio" accessibilityLabel={o} accessibilityState={{ checked: answers[q.id] === o }} aria-checked={answers[q.id] === o} key={o} onPress={() => set(q.id, o)} style={[styles.opt, answers[q.id] === o && styles.optOn]}>
                  <Text style={[styles.optText, answers[q.id] === o && styles.optTextOn]}>{o}</Text>
                </Pressable>
              ))}
            </View>
          )}

          {q.qtype === 'multi' && (q.options || []).map((o: string) => (
            <CheckRow key={o} label={o} value={Array.isArray(answers[q.id]) && answers[q.id].includes(o)} onChange={() => toggleMulti(q.id, o)} />
          ))}

          {q.qtype === 'rating' && (
            <View style={styles.rowGapTop} accessibilityRole="radiogroup" accessibilityLabel={q.prompt}>
              {[1, 2, 3, 4, 5].map((n) => (
                <Pressable accessibilityRole="radio" accessibilityLabel={`${n} out of 5`} accessibilityState={{ checked: String(answers[q.id]) === String(n) }} aria-checked={String(answers[q.id]) === String(n)} key={n} onPress={() => set(q.id, String(n))} style={[styles.rate, String(answers[q.id]) === String(n) && styles.rateOn]}>
                  <Text style={[styles.rateText, String(answers[q.id]) === String(n) && styles.optTextOn]}>{n}</Text>
                </Pressable>
              ))}
            </View>
          )}

          {q.qtype === 'boolean' && (
            <View style={styles.rowGapTop} accessibilityRole="radiogroup" accessibilityLabel={q.prompt}>
              {['Yes', 'No'].map((v) => (
                <Pressable accessibilityRole="radio" accessibilityLabel={v} accessibilityState={{ checked: answers[q.id] === v }} aria-checked={answers[q.id] === v} key={v} onPress={() => set(q.id, v)} style={[styles.opt, styles.fill, answers[q.id] === v && styles.optOn]}>
                  <Text style={[styles.optText, answers[q.id] === v && styles.optTextOn]}>{v}</Text>
                </Pressable>
              ))}
            </View>
          )}

          {/* ---- The box is named after the QUESTION it answers -------------
              These two had no accessibilityLabel, so the browser fell back to
              the placeholder and every free-text box in every council survey
              computed the same name: "Your answer". A resident moving through
              the form heard one identical control after another, with the
              question sitting beside it as unconnected text — and the
              placeholder disappears the moment they start typing, so the name
              was not even stable (WCAG 3.3.2 Labels or Instructions and 4.1.2,
              Level A; 2.4.6 at AA). It was the one unlabelled input on
              thirty-nine screens. The Suburb field a dozen lines below already
              did the right thing. `required` matches the star drawn on the
              prompt above, so the obligation is in the tree and not only in the
              red asterisk (colour alone, WCAG 1.4.1). */}
          {['text', 'email', 'number'].includes(q.qtype) && (
            <Field placeholder="Your answer" accessibilityLabel={q.prompt} required={!!q.isRequired} value={answers[q.id] || ''} onChangeText={(t) => set(q.id, t)}
              keyboardType={q.qtype === 'number' ? 'numeric' : q.qtype === 'email' ? 'email-address' : 'default'} autoCapitalize={q.qtype === 'email' ? 'none' : 'sentences'} />
          )}
          {q.qtype === 'textarea' && <Field placeholder="Your answer" accessibilityLabel={q.prompt} required={!!q.isRequired} value={answers[q.id] || ''} onChangeText={(t) => set(q.id, t)} multiline />}
        </Card>
      ))}

      {/* Optional demographics — only what this consultation asks for */}
      {(demographics.suburb || demographics.age || demographics.gender) && <>
        <SectionTitle>About you (optional)</SectionTitle>
        <Card style={styles.bottom3}>
          {demographics.suburb && <Field label="Suburb" placeholder="Your suburb" value={demo.suburb || ''} onChangeText={(t) => setDemo((d) => ({ ...d, suburb: t }))} />}
          {demographics.age && <View style={styles.bottom4}><Text style={styles.demoLabel}>Age</Text><Select value={demo.age_band} options={AGE_BANDS.map((a) => ({ value: a, label: a }))} onChange={(v) => setDemo((d) => ({ ...d, age_band: v }))} placeholder="Select age range" /></View>}
          {demographics.gender && <View style={styles.bottom2}><Text style={styles.demoLabel}>Gender</Text><Select value={demo.gender} options={GENDERS.map((g) => ({ value: g, label: g }))} onChange={(v) => setDemo((d) => ({ ...d, gender: v }))} placeholder="Select" /></View>}
        </Card>
      </>}

      <Button title={survey.responded ? 'Update my response' : 'Submit response'} busy={busy} onPress={submit} style={styles.bottom6} />
    </Screen>
  );
}

const useStyles = makeStyles(() => ({
  project: { ...type.small, color: colors.textDim, marginBottom: 2 },
  q: { ...type.label, color: colors.text, fontSize: fs(15), marginBottom: spacing(2) },
  help: { ...type.small, color: colors.textDim, marginBottom: spacing(2) },
  opt: { borderWidth: 1, borderColor: colors.line, borderRadius: radius.sm, paddingVertical: 12, paddingHorizontal: 14, marginTop: spacing(2), alignItems: 'center' },
  optOn: { borderColor: colors.brand, backgroundColor: colors.brandDim },
  optText: { ...type.body, color: colors.text },
  optTextOn: { color: colors.brand, fontWeight: '700' },
  rate: { width: 48, height: 48, borderRadius: radius.sm, borderWidth: 1, borderColor: colors.line, alignItems: 'center', justifyContent: 'center' },
  rateOn: { borderColor: colors.brand, backgroundColor: colors.brandDim },
  rateText: { ...type.h3, color: colors.text },
  demoLabel: { ...type.label, color: colors.text, marginBottom: spacing(2) },
  thanksTitle: { ...type.h2, color: colors.brand, marginBottom: spacing(2) },
  thanksBody: { ...type.body, color: colors.text, lineHeight: 21 },
  /* moved from inline styles (Styling R3) */
  top4: { marginTop: spacing(4) },
  bottom3: { marginBottom: spacing(3) },
  danger: { color: colors.danger },
  rowGapTop: { flexDirection: 'row', gap: 8, marginTop: spacing(2) },
  fill: { flex: 1 },
  bottom4: { marginBottom: spacing(4) },
  bottom2: { marginBottom: spacing(2) },
  bottom6: { marginBottom: spacing(6) },
}));
