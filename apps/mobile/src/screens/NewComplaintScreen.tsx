import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { colors, radius, spacing, makeStyles, fs } from '../theme';
import { Banner, Button } from '../components/ui';
import { FieldLabel, Select } from '../components/inputs';
import { Screen } from '../components/Screen';
import { portal } from '../api/portal';
import type { AppScreenProps } from '../navigation/types';
import { CollectionNotice } from './HelpScreens';

const TITLE: Record<string, string> = { complaint: 'Make a complaint', compliment: 'Give a compliment', suggestion: 'Make a suggestion' };

export function NewComplaintScreen({ route, navigation }: AppScreenProps<'NewComplaint'>) {
  const styles = useStyles();
  const kind = (route.params as any)?.kind || 'complaint';
  const [cats, setCats] = useState<Array<{ id: string; name: string; description?: string }>>([]);
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [subject, setSubject] = useState('');
  const [description, setDescription] = useState('');
  const [expectedResult, setExpectedResult] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ reference: string } | null>(null);
  useEffect(() => { portal.complaintCategories(kind).then(setCats).catch(() => setCats([])); }, [kind]);

  const submit = async () => {
    if (busy) return;
    setError(null);
    if (!subject.trim() && !description.trim()) { setError('Tell us what it is about.'); return; }
    setBusy(true);
    try {
      const r = await portal.lodgeComplaint({ kind, categoryId, subject: subject.trim(), description: description.trim(), expectedResult: expectedResult.trim() || undefined });
      setDone({ reference: r.reference });
    } catch (e: any) { setError(e?.message || 'Could not send it. Please try again.'); }
    finally { setBusy(false); }
  };

  if (done) {
    return (
      <Screen title={TITLE[kind]}>
        <Banner kind="success">{`Thank you. Your reference is ${done.reference}.`}</Banner>
        <Text style={styles.hint}>{kind === 'compliment' ? 'We will pass it on.' : 'The council will acknowledge it and let you know what happens. You can follow it under Feedback and complaints.'}</Text>
        <Button title="Done" onPress={() => navigation.navigate('Complaints')} style={styles.top3} />
      </Screen>
    );
  }
  return (
    <Screen footerNote={<Banner kind="error">{error}</Banner>} title={TITLE[kind]}
      footer={<View style={styles.rowGap}>
        <Button title="Cancel" variant="ghost" onPress={() => navigation.goBack()} style={styles.fill} />
        <Button title="Send" onPress={submit} busy={busy} style={styles.flex1_3} />
      </View>}>
      {/* A COMBO BOX, NOT A COLUMN OF CARDS (9 November testing list). Eight
          cards pushed "In a few words" below the fold; the choice is one field
          like any other. The description of the chosen one is shown under it. */}
      {cats.length > 0 && <>
        <FieldLabel>What it is about</FieldLabel>
        <Select title="What it is about" value={categoryId} placeholder="Choose what it is about"
          options={cats.map((c) => ({ value: c.id, label: c.name }))} onChange={setCategoryId} />
        {(() => { const d = cats.find((c) => c.id === categoryId)?.description; return d ? <Text style={styles.hint}>{d}</Text> : null; })()}
        <View style={styles.spacer3} />
      </>}
      <FieldLabel required>In a few words</FieldLabel>
      <TextInput accessibilityLabel="In a few words, required" value={subject} onChangeText={setSubject} maxLength={200}
        placeholder={kind === 'compliment' ? 'For example, helpful library staff' : 'For example, bin missed three weeks running'}
        placeholderTextColor={colors.textDim} style={styles.input} />
      <View style={styles.spacer3} />
      <FieldLabel>Tell us more</FieldLabel>
      <TextInput accessibilityLabel="Tell us more" value={description} onChangeText={setDescription} multiline
        placeholder="What happened, when, and what you would like the council to do" placeholderTextColor={colors.textDim} style={styles.textarea} />
      <View style={styles.spacer3} />
      <FieldLabel>What is your expected result?</FieldLabel>
      <TextInput accessibilityLabel="What is your expected result?" value={expectedResult} onChangeText={setExpectedResult} multiline maxLength={2000}
        placeholder={kind === 'compliment' ? 'For example, pass my thanks on to the team' : kind === 'suggestion' ? 'For example, a pedestrian crossing outside the school' : 'For example, the bin collected and an apology'}
        placeholderTextColor={colors.textDim} style={[styles.textarea, styles.minHPx90]} />
      <Text style={styles.hint}>Only you and the council can see this. A complaint about a staff member or about privacy is seen only by the officers who handle those.</Text>
      <CollectionNotice context="complaint" />
    </Screen>
  );
}

const useStyles = makeStyles(() => ({
  input: { borderWidth: 1, borderColor: colors.line, borderRadius: radius.md, padding: spacing(3), color: colors.text, backgroundColor: colors.card, fontSize: fs(15) },
  textarea: { borderWidth: 1, borderColor: colors.line, borderRadius: radius.md, padding: spacing(3), minHeight: 140, textAlignVertical: 'top', color: colors.text, backgroundColor: colors.card, fontSize: fs(15) },
  hint: { color: colors.textDim, fontSize: fs(13), lineHeight: 19, marginTop: spacing(2) },
  /* moved from inline styles (Styling R3) */
  top3: { marginTop: spacing(3) },
  rowGap: { flexDirection: 'row', gap: 10 },
  fill: { flex: 1 },
  flex1_3: { flex: 1.3 },
  spacer3: { height: spacing(3) },
  minHPx90: { minHeight: 90 },
}));
