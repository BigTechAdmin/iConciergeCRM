import React, { useCallback, useEffect, useState } from 'react';
import { Linking, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { colors, radius, spacing, type, makeStyles, fs } from '../theme';
import { Ionicons } from '../components/icons';
import { Screen } from '../components/Screen';
import { Banner, Button, Card, EmptyState, Lede, Loading, SectionTitle } from '../components/ui';
import { portal } from '../api/portal';

/**
 * Help and Information (CRM-04).
 *
 * The council's published articles for residents: browse by category, search,
 * read, and say whether it helped. Reachable signed in AND signed out, so a
 * council can send people here from its website. The server only ever returns
 * articles the council has published for the community, and only their
 * resident-facing body.
 */

/** An article body is the council's rich text. It is drawn here as text,
 *  paragraph by paragraph, never as HTML. */
export function htmlToParagraphs(html: string): Array<{ kind: 'p' | 'h' | 'li'; text: string }> {
  const out: Array<{ kind: 'p' | 'h' | 'li'; text: string }> = [];
  const decode = (s: string) => s.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&rsquo;|&lsquo;/g, "'").replace(/&ldquo;|&rdquo;/g, '"').replace(/&[a-z#0-9]+;/gi, ' ');
  const re = /<(h[1-6]|p|li)[^>]*>([\s\S]*?)<\/\1>/gi;
  let m: RegExpExecArray | null; let any = false;
  while ((m = re.exec(String(html || '')))) {
    any = true;
    const text = decode(m[2].replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')).trim();
    if (text) out.push({ kind: m[1].toLowerCase().startsWith('h') ? 'h' : m[1].toLowerCase() === 'li' ? 'li' : 'p', text });
  }
  if (!any) {
    const text = decode(String(html || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
    if (text) out.push({ kind: 'p', text });
  }
  return out;
}

export function HelpScreen({ navigation }: any) {
  const styles = useStyles();
  const [cats, setCats] = useState<any[]>([]);
  const [cat, setCat] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<any[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { portal.helpCategories().then(setCats).catch(() => setCats([])); }, []);
  // Whether the council has published anything for residents at all.
  const [anyPublished, setAnyPublished] = useState<boolean | null>(null);
  useEffect(() => { portal.helpArticles('', null).then((r) => setAnyPublished((r || []).length > 0)).catch(() => setAnyPublished(null)); }, []);
  const load = useCallback(async () => {
    try { setError(null); setRows(await portal.helpArticles(q.trim(), cat)); } catch (e: any) { setRows([]); setError(e?.message || 'Could not load help.'); }
  }, [q, cat]);
  useEffect(() => { const t = setTimeout(load, 300); return () => clearTimeout(t); }, [load]);
  return (
    <Screen title="Help and information">
      <Banner kind="error">{error}</Banner>
      <Lede>Answers from the council to the questions people ask most.</Lede>
      <TextInput accessibilityLabel="Search help" value={q} onChangeText={setQ} placeholder="Search, for example bin day" placeholderTextColor={colors.textDim} style={styles.input} />
      <View style={styles.chips}>
        <Pressable accessibilityRole="button" aria-pressed={cat === null} accessibilityState={{ selected: cat === null }} onPress={() => setCat(null)} style={[styles.chip, cat === null && styles.chipOn]}><Text style={[styles.chipText, cat === null && styles.chipTextOn]}>All</Text></Pressable>
        {cats.map((c) => (
          <Pressable key={c.id} accessibilityRole="button" aria-pressed={cat === c.id} accessibilityState={{ selected: cat === c.id }} onPress={() => setCat(c.id)} style={[styles.chip, cat === c.id && styles.chipOn]}>
            <Text style={[styles.chipText, cat === c.id && styles.chipTextOn]}>{c.name}</Text>
          </Pressable>
        ))}
      </View>
      {rows === null ? <Loading label="Loading…" /> : rows.length === 0 && !error ? (
        /* "Nothing found" for every word a tester tried (crm-2026-11-06a) was
           true but misleading: the council had published no articles for
           residents at all. That is said plainly, so nobody keeps guessing. */
        anyPublished === false
          ? <EmptyState title="No help articles yet" body="The council has not published any help articles for residents yet. Please contact the council with your question." />
          : <EmptyState title="Nothing found" body="Try other words, or contact the council." />
      ) : rows.map((a) => (
        <Pressable key={a.id} accessibilityRole="button" accessibilityLabel={a.title} onPress={() => navigation.navigate('HelpArticle', { id: a.id })}>
          <Card><Text style={styles.title}>{a.title}</Text>{a.summary ? <Text style={styles.meta}>{a.summary}</Text> : null}</Card>
        </Pressable>
      ))}
    </Screen>
  );
}

export function HelpArticleScreen({ route }: any) {
  const styles = useStyles();
  const id = route?.params?.id;
  const [a, setA] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [voted, setVoted] = useState<boolean | null>(null);
  const [comment, setComment] = useState('');
  const [thanks, setThanks] = useState<string | null>(null);
  useEffect(() => { portal.helpArticle(id).then(setA).catch((e: any) => setError(e?.message || 'That article is not available.')); }, [id]);
  const send = async (helpful: boolean, withComment = false) => {
    try {
      await portal.helpFeedback(id, { helpful, comment: withComment ? comment.trim() || undefined : undefined, channel: Platform.OS === 'web' ? 'web' : 'app' });
      setVoted(helpful); setThanks(withComment ? 'Thank you, the council will see your comment.' : 'Thank you for telling us.');
    } catch (e: any) { setError(e?.message || 'Could not send that.'); }
  };
  if (!a) return <Screen title="Help"><Banner kind="error">{error}</Banner>{!error && <Loading label="Loading…" />}</Screen>;
  return (
    <Screen title={a.title}>
      <Banner kind="error">{error}</Banner>
      {a.summary ? <Lede>{a.summary}</Lede> : null}
      {htmlToParagraphs(a.body).map((p, i) => (
        <Text key={i} accessibilityRole={p.kind === 'h' ? 'header' : undefined} style={p.kind === 'h' ? styles.h : styles.p}>{p.kind === 'li' ? `•  ${p.text}` : p.text}</Text>
      ))}
      {a.attachments?.length > 0 && <>
        <SectionTitle>Documents</SectionTitle>
        {a.attachments.map((f: any) => (
          <Pressable key={f.id} accessibilityRole="link" onPress={() => Linking.openURL(portal.helpAttachmentUrl(a.id, f.id))}>
            <Text style={styles.link}>{f.filename}</Text>
          </Pressable>
        ))}
      </>}
      <SectionTitle>Was this helpful?</SectionTitle>
      <Banner kind="success">{thanks}</Banner>
      {voted === null ? (
        <View style={styles.rowGap}>
          <Button title="Yes" onPress={() => send(true)} style={styles.fill} />
          <Button title="No" variant="ghost" onPress={() => send(false)} style={styles.fill} />
        </View>
      ) : !voted && !thanks?.includes('comment') ? (
        <View>
          <TextInput accessibilityLabel="What were you looking for?" value={comment} onChangeText={setComment} multiline placeholder="What were you looking for?" placeholderTextColor={colors.textDim} style={styles.textarea} />
          <Button title="Send" onPress={() => send(false, true)} style={styles.top2} />
        </View>
      ) : null}
    </Screen>
  );
}

/** Up to three articles that may answer it before a resident lodges. */
export function HelpSuggestions({ typeId, text, onOpen }: { typeId?: string | null; text?: string; onOpen: (id: string) => void }) {
  const styles = useStyles();
  const [rows, setRows] = useState<any[]>([]);
  useEffect(() => {
    if (!typeId && String(text || '').trim().length < 4) { setRows([]); return; }
    const t = setTimeout(() => { portal.helpSuggest(typeId || undefined, text || '').then(setRows).catch(() => setRows([])); }, 400);
    return () => clearTimeout(t);
  }, [typeId, text]);
  if (!rows.length) return null;
  return (
    <Card>
      <Text style={styles.title}>These may help</Text>
      {rows.map((a) => (
        <Pressable key={a.id} accessibilityRole="link" onPress={() => onOpen(a.id)}><Text style={styles.link}>{a.title}</Text></Pressable>
      ))}
    </Card>
  );
}

/** What the council will do with what the resident is about to give it: the
 *  council's own words, or the default for its state (CRM-12). Shown, not
 *  ticked: a collection notice informs, it does not ask for consent. */
export function CollectionNotice({ context }: { context: 'registration' | 'request' | 'complaint' }) {
  const styles = useStyles();
  const [body, setBody] = useState<string | null>(null);
  useEffect(() => { portal.privacyNotice(context).then((r) => setBody(r?.body || null)).catch(() => setBody(null)); }, [context]);
  /* COLLAPSED UNTIL ASKED FOR (crm-2026-11-05c). The notice was a paragraph
     of a dozen lines on the first screen of every request, between the
     description and the category, and residents scrolled past it. It is still
     the council's collection notice, so it stays on the screen and one tap
     away: a button that says what it is and whether it is open. */
  const [open, setOpen] = useState(false);
  if (!body) return null;
  return (
    <View style={styles.top3}>
      <Pressable accessibilityRole="button" aria-expanded={open} accessibilityLabel={open ? 'Your privacy, hide the details' : 'Your privacy, read how the council uses your information'}
        onPress={() => setOpen((o) => !o)} style={styles.noticeToggle}>
        <Ionicons name="shield-checkmark-outline" size={16} color={colors.brand} />
        <Text style={styles.noticeHead}>Your privacy</Text>
        <Text style={styles.noticeMore}>{open ? 'Hide' : 'Read more'}</Text>
        <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={16} color={colors.brand} />
      </Pressable>
      {open && <Text accessibilityLabel="Privacy collection notice" style={styles.notice}>{body}</Text>}
    </View>
  );
}

const useStyles = makeStyles(() => ({
  input: { borderWidth: 1, borderColor: colors.line, borderRadius: radius.md, padding: spacing(3), color: colors.text, backgroundColor: colors.card, fontSize: fs(15), marginBottom: spacing(3) },
  textarea: { borderWidth: 1, borderColor: colors.line, borderRadius: radius.md, padding: spacing(3), minHeight: 90, textAlignVertical: 'top', color: colors.text, backgroundColor: colors.card, fontSize: fs(15) },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing(2), marginBottom: spacing(3) },
  chip: { borderWidth: 1, borderColor: colors.line, borderRadius: radius.pill, paddingVertical: 6, paddingHorizontal: 12, backgroundColor: colors.card },
  chipOn: { backgroundColor: colors.brand, borderColor: colors.brand },
  chipText: { color: colors.text, fontSize: fs(13) },
  chipTextOn: { color: colors.onBrand, fontWeight: '700' },
  title: { ...(type.h3 as any), color: colors.text },
  meta: { color: colors.textDim, fontSize: fs(13), lineHeight: 19, marginTop: 4 },
  h: { ...(type.h3 as any), color: colors.text, marginTop: spacing(3), marginBottom: spacing(1) },
  p: { color: colors.text, fontSize: fs(15), lineHeight: 22, marginBottom: spacing(2) },
  link: { color: colors.brandLight, fontSize: fs(15), textDecorationLine: 'underline', paddingVertical: 6 },
  noticeHead: { color: colors.text, fontSize: fs(13), fontWeight: '700', flex: 1 },
  noticeMore: { color: colors.brand, fontSize: fs(13), fontWeight: '600' },
  noticeToggle: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44 },
  notice: { color: colors.textDim, fontSize: fs(12.5), lineHeight: 18 },
  /* moved from inline styles (Styling R3) */
  rowGap: { flexDirection: 'row', gap: 10 },
  fill: { flex: 1 },
  top2: { marginTop: spacing(2) },
  top3: { marginTop: spacing(3) },
}));
