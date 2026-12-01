import React, { useCallback, useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, spacing, type, makeStyles, fs } from '../theme';
import { Screen } from '../components/Screen';
import { Banner, Button, Card, Loading, SectionTitle, StatusPill } from '../components/ui';
import { portal } from '../api/portal';
import { shortDate } from '../util/format';
import type { ResidentComplaintDetail } from '../api/types';
import type { AppScreenProps } from '../navigation/types';

/**
 * One complaint, compliment or suggestion of the resident's own: its stage,
 * the council's messages on it, and the outcome once the council has sent it.
 * Never an internal note, never the name of the officer or of a staff member
 * it is about.
 */
export function ComplaintDetailScreen({ route }: AppScreenProps<'ComplaintDetail'>) {
  const styles = useStyles();
  const { id } = route.params;
  const [c, setC] = useState<ResidentComplaintDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  const load = useCallback(async () => {
    try { setError(null); setC(await portal.myComplaint(id)); } catch (e: any) { setError(e?.message || 'Could not load this.'); }
  }, [id]);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const add = async () => {
    if (busy) return;
    if (!info.trim()) { setError('Write what you would like to add.'); return; }
    setBusy(true); setError(null);
    try { await portal.addComplaintInfo(id, info.trim()); setInfo(''); setSent('Added. The council can see it.'); await load(); }
    catch (e: any) { setError(e?.message || 'Could not add that.'); } finally { setBusy(false); }
  };
  if (!c) return <Screen title="Feedback" scroll={false}><Banner kind="error">{error}</Banner>{!error && <Loading label="Loading…" />}</Screen>;
  return (
    <Screen title={c.reference}>
      <Banner kind="error">{error}</Banner>
      <Banner kind="success">{sent}</Banner>
      <Card>
        <View style={styles.head}><Text style={styles.name}>{c.subject}</Text><StatusPill label={c.stageName} color={c.closedAt ? colors.success : colors.brandLight} /></View>
        <Text style={styles.meta}>{c.kindLabel}{c.categoryName ? ` · ${c.categoryName}` : ''} · sent {shortDate(c.receivedAt)}</Text>
        {c.description ? <Text style={styles.body}>{c.description}</Text> : null}
        {(c as any).expectedResult ? <Text style={styles.body}>{`Expected result: ${(c as any).expectedResult}`}</Text> : null}
        {c.dueAt && !c.closedAt ? <Text style={styles.meta}>The council aims to respond by {shortDate(c.dueAt)}.</Text> : null}
      </Card>
      {c.outcomeLabel ? (
        <>
          <SectionTitle>Outcome</SectionTitle>
          <Card>
            <Text style={styles.name}>{c.outcomeLabel}</Text>
            {c.findings ? <Text style={styles.body}>{c.findings}</Text> : null}
            {c.remedy ? <Text style={styles.body}>{c.remedy}</Text> : null}
            {c.kind === 'complaint' ? <Text style={styles.meta}>If you are not satisfied, you can contact the council and ask for an internal review.</Text> : null}
          </Card>
        </>
      ) : null}
      <SectionTitle>Messages</SectionTitle>
      {c.notes.length === 0 ? <Text style={styles.meta}>No messages yet.</Text> : c.notes.map((n) => (
        <Card key={n.id}><Text style={styles.meta}>{n.author} · {shortDate(n.createdAt)}</Text><Text style={styles.body}>{n.body}</Text></Card>
      ))}
      {!c.closedAt && <>
        <SectionTitle>Add information</SectionTitle>
        <TextInput accessibilityLabel="Add information" value={info} onChangeText={setInfo} multiline placeholder="Anything else the council should know"
          placeholderTextColor={colors.textDim} style={styles.textarea} />
        <Button title="Add" onPress={add} busy={busy} style={styles.top2} />
      </>}
      <SectionTitle>Progress</SectionTitle>
      {c.history.map((h, i) => <Text key={i} style={styles.meta}>{shortDate(h.changedAt)}: {h.stage}</Text>)}
    </Screen>
  );
}

const useStyles = makeStyles(() => ({
  head: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: spacing(2) },
  name: { ...(type.h3 as any), color: colors.text, flexShrink: 1 },
  meta: { color: colors.textDim, fontSize: fs(12.5), lineHeight: 18, marginTop: 4 },
  body: { color: colors.text, fontSize: fs(14.5), lineHeight: 21, marginTop: spacing(2) },
  textarea: { borderWidth: 1, borderColor: colors.line, borderRadius: radius.md, padding: spacing(3), minHeight: 100, textAlignVertical: 'top', color: colors.text, backgroundColor: colors.card, fontSize: fs(15) },
  /* moved from inline styles (Styling R3) */
  top2: { marginTop: spacing(2) },
}));
