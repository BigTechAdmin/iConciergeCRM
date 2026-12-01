import React, { useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { colors, radius, spacing, makeStyles, fs } from '../theme';
import { Screen } from '../components/Screen';
import { Banner, Button } from '../components/ui';
import { portal } from '../api/portal';
import type { AppScreenProps } from '../navigation/types';
import { useAuth } from '../auth/AuthContext';
import { Ionicons } from '../components/icons';

/* =============================================================================
 * THE ASSISTANT (CRM-15)
 *
 * Ask when a bin is collected, ask a question the council's help articles
 * answer, or describe a problem and have it lodged. It is labelled automated on
 * every reply, it answers only from the council's own information and your own
 * account, it does not discuss rates or payments, and "talk to a person" hands
 * the conversation to customer service.
 *
 * ONE PLACE FOR BOTH (11 November, Changes for Claude v1). "Help and
 * information" and the Concierge were two menu entries that did overlapping
 * things. They are one screen now, with two doors at the top that say what
 * each is for: "Find out" (questions answered from the council's information,
 * plus every help topic to browse) and "Get it done" (report a problem such as
 * a pothole, lodged as a service request). Every reply is labelled as
 * information or as an action, so a resident can tell an answer from something
 * done on their behalf. "Describe it and we'll sort it" on My Service Requests
 * opens this screen at "Get it done".
 * ===========================================================================*/
type Action = { label: string; screen: 'PayRates' | 'Properties' | 'HelpArticle'; params?: Record<string, string> };
type Msg = { role: 'resident' | 'assistant'; text: string; kind?: 'information' | 'action' | 'other'; sources?: Array<{ kind: string; id?: string; title: string }>; request?: { id: string; reference: string } | null; actions?: Action[] };
/* A reply's buttons open the app's own screens, from this list only, and only
   when the council has that part of the app switched on (9 November). Before
   this, "Open Rates" was a suggestion: pressing it sent the words "Open Rates"
   back, which mention rates, so the resident was refused a second time. */
const ACTION_MODULE: Record<Action['screen'], string | null> = { PayRates: 'rates', Properties: 'properties', HelpArticle: null };

const ASK_CHIPS = ['When is my bin collected?', 'How do I book a hard waste collection?', 'Talk to a person'];
const DO_CHIPS = ['Report a pothole', 'Report a broken streetlight', 'Report a missed bin', 'Talk to a person'];
const GREETING = {
  ask: 'Hello. Ask me a question and I will answer from the council\'s published information and your own account, for example when your bins are collected. You can also browse every help topic.',
  do: 'Hello. Tell me what the problem is and where it is, for example "pothole outside 9 Poplar Avenue". I will check it with you, then lodge it as a service request and give you the request number.',
};

export function AssistantScreen({ navigation, route }: AppScreenProps<'Assistant'>) {
  const styles = useStyles();
  const [mode, setMode] = useState<'ask' | 'do'>(route.params?.mode === 'do' ? 'do' : 'ask');
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [msgs, setMsgs] = useState<Msg[]>([{ role: 'assistant', text: GREETING[route.params?.mode === 'do' ? 'do' : 'ask'] }]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [chips, setChips] = useState<string[]>(route.params?.mode === 'do' ? DO_CHIPS : ASK_CHIPS);
  const choose = (m: 'ask' | 'do') => {
    if (m === mode) return;
    setMode(m);
    setChips(m === 'do' ? DO_CHIPS : ASK_CHIPS);
    // Said in the conversation, so the change of door is visible where the
    // resident is reading, and the conversation itself carries on.
    setMsgs((x) => [...x, { role: 'assistant', text: GREETING[m] }]);
  };
  const { isModuleOn } = useAuth();
  const usable = (a: Action) => a && ACTION_MODULE[a.screen] !== undefined && (ACTION_MODULE[a.screen] === null || isModuleOn(ACTION_MODULE[a.screen] as any));
  const openAction = (a: Action) => {
    if (!usable(a)) return;
    if (a.screen === 'HelpArticle') { if (a.params?.id) navigation.navigate('HelpArticle', { id: a.params.id }); return; }
    (navigation.navigate as any)(a.screen);
  };
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null);

  const send = async (said?: string) => {
    const message = String(said ?? text).trim();
    if (!message || busy) return;
    setBusy(true); setError(null); setText('');
    setMsgs((m) => [...m, { role: 'resident', text: message }]);
    try {
      const r = await portal.assistant(message, conversationId);
      setConversationId(r.conversationId);
      setMsgs((m) => [...m, { role: 'assistant', text: r.reply, kind: r.kind, sources: r.sources, request: r.request, actions: (r.actions || []).filter(usable) }]);
      setChips(r.suggestions || []);
    } catch (e: any) {
      setError(e?.message || 'The Concierge could not answer just now.');
    } finally {
      setBusy(false);
      setTimeout(() => scroll.current?.scrollToEnd({ animated: true }), 50);
    }
  };

  const openSource = (s: { kind: string; id?: string }) => {
    if (s.kind === 'kb_article' && s.id) navigation.navigate('HelpArticle', { id: s.id });
  };

  return (
    <Screen title="Ask the Concierge" scroll={false}
      footer={<View style={styles.gap2}>
        <View style={styles.chips}>{chips.map((c) => (
          <Pressable key={c} accessibilityRole="button" onPress={() => send(c)} style={styles.chip}><Text style={styles.chipText}>{c}</Text></Pressable>
        ))}</View>
        <View style={styles.rowGap}>
          <TextInput accessibilityLabel="Your message" value={text} onChangeText={setText} placeholder="Type a message" placeholderTextColor={colors.textDim}
            style={styles.input} multiline onSubmitEditing={() => send()} />
          <Button title="Send" onPress={() => send()} busy={busy} />
        </View>
      </View>}>
      <View style={styles.body}>
      {/* The two doors. A tab pair, so a screen reader hears which is chosen. */}
      <View style={styles.modes} accessibilityRole="tablist">
        {([['ask', 'Find out', 'Ask a question or browse help topics', 'search-outline'], ['do', 'Get it done', 'Report a problem as a service request', 'construct-outline']] as const).map(([k, title, sub, icon]) => {
          const on = mode === k;
          return (
            <Pressable key={k} accessibilityRole="tab" accessibilityState={{ selected: on }} aria-selected={on} onPress={() => choose(k)} style={[styles.mode, on && styles.modeOn]}>
              <View style={styles.modeHead}><Ionicons name={icon} size={16} color={on ? colors.onBrand : colors.brand} /><Text style={[styles.modeTitle, on && styles.onBrand]}>{title}</Text></View>
              <Text style={[styles.modeSub, on && styles.onBrand]}>{sub}</Text>
            </Pressable>
          );
        })}
      </View>
      {mode === 'ask' && (
        <Pressable accessibilityRole="link" onPress={() => navigation.navigate('Help')} style={styles.browse}>
          <Ionicons name="book-outline" size={16} color={colors.brand} /><Text style={styles.browseText}>Browse help topics</Text>
        </Pressable>
      )}
      <Text style={styles.label} accessibilityRole="text">The Concierge is automated. It answers from the council's published information and your own account, and never shows amounts owing or takes payments in chat.</Text>
      <Banner>{error}</Banner>
      <ScrollView ref={scroll} style={styles.fill} contentContainerStyle={styles.scroll} accessibilityLiveRegion="polite" aria-live="polite">
        {msgs.map((m, i) => (
          <View key={i} style={[styles.bubble, m.role === 'resident' ? styles.mine : styles.theirs]}>
            {m.role === 'assistant' && (
              <View style={styles.whoRow}>
                <Text style={styles.who}>Concierge (automated)</Text>
                {m.kind === 'information' && <Text style={[styles.tag, styles.tagInfo]}>Information</Text>}
                {m.kind === 'action' && <Text style={[styles.tag, styles.tagAction]}>{m.request ? 'Service request lodged' : 'Action'}</Text>}
              </View>
            )}
            <Text style={m.role === 'resident' ? styles.mineText : styles.theirsText}>{m.text}</Text>
            {(m.actions || []).map((a) => (
              <Pressable key={a.label} accessibilityRole="button" onPress={() => openAction(a)} style={styles.action}><Text style={styles.actionText}>{a.label}</Text></Pressable>
            ))}
            {(m.sources || []).filter((s) => s.kind === 'kb_article' && !(m.actions || []).some((a) => a.screen === 'HelpArticle')).map((s) => (
              <Pressable key={s.id} accessibilityRole="link" onPress={() => openSource(s)}><Text style={styles.link}>{s.title}</Text></Pressable>
            ))}
            {m.request && <Pressable accessibilityRole="link" onPress={() => navigation.navigate('ServiceRequestDetail', { id: m.request!.id })}><Text style={styles.link}>Open request {m.request.reference}</Text></Pressable>}
          </View>
        ))}
      </ScrollView>
      </View>
    </Screen>
  );
}

const useStyles = makeStyles(() => ({
  body: { flex: 1, paddingHorizontal: spacing(4), paddingTop: spacing(3) },
  action: { alignSelf: 'flex-start', marginTop: spacing(2), backgroundColor: colors.brand, borderRadius: radius.pill, paddingVertical: 8, paddingHorizontal: 16 },
  actionText: { color: colors.onBrand, fontSize: fs(14), fontWeight: '600' },
  label: { color: colors.textDim, fontSize: fs(12.5), lineHeight: 18, marginBottom: spacing(2) },
  bubble: { borderRadius: radius.md, padding: spacing(3), marginBottom: spacing(2), maxWidth: '88%' },
  mine: { alignSelf: 'flex-end', backgroundColor: colors.brand },
  theirs: { alignSelf: 'flex-start', backgroundColor: colors.card, borderWidth: 1, borderColor: colors.line },
  mineText: { color: colors.onBrand, fontSize: fs(15), lineHeight: 21 },
  theirsText: { color: colors.text, fontSize: fs(15), lineHeight: 21 },
  who: { color: colors.textDim, fontSize: fs(11.5) },
  link: { color: colors.brandLight, fontSize: fs(14), textDecorationLine: 'underline', paddingTop: 6 },
  input: { flex: 1, borderWidth: 1, borderColor: colors.line, borderRadius: radius.md, padding: spacing(3), color: colors.text, backgroundColor: colors.card, fontSize: fs(15), maxHeight: 120 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing(2) },
  chip: { borderWidth: 1, borderColor: colors.line, borderRadius: radius.pill, paddingVertical: 6, paddingHorizontal: 12, backgroundColor: colors.card },
  chipText: { color: colors.text, fontSize: fs(13) },
  modes: { flexDirection: 'row', gap: spacing(2), marginBottom: spacing(2) },
  mode: { flex: 1, borderWidth: 1, borderColor: colors.brand, borderRadius: radius.md, padding: spacing(3), backgroundColor: colors.card },
  modeOn: { backgroundColor: colors.brand },
  modeHead: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  modeTitle: { color: colors.brand, fontWeight: '700', fontSize: fs(15) },
  modeSub: { color: colors.textDim, fontSize: fs(12.5), marginTop: 2 },
  onBrand: { color: colors.onBrand },
  browse: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: spacing(2) },
  browseText: { color: colors.brand, fontWeight: '600', fontSize: fs(14), textDecorationLine: 'underline' },
  whoRow: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 2 },
  tag: { fontSize: fs(11), fontWeight: '700', borderRadius: radius.pill, paddingVertical: 1, paddingHorizontal: 8, overflow: 'hidden' },
  tagInfo: { color: colors.brand, backgroundColor: colors.brandTint },
  tagAction: { color: colors.onBrand, backgroundColor: colors.success },
  /* moved from inline styles (Styling R3) */
  gap2: { gap: spacing(2) },
  rowGap: { flexDirection: 'row', gap: 8, alignItems: 'flex-end' },
  fill: { flex: 1 },
  scroll: { paddingBottom: spacing(4) },
}));
