import React, { useCallback, useEffect, useState } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, spacing, type, makeStyles, fs } from '../theme';
import { Banner, Button, Card, EmptyState, Field, Lede, Loading, SectionTitle } from '../components/ui';
import { CheckRow, FieldLabel, Select } from '../components/inputs';
import { Screen } from '../components/Screen';
import { Ionicons } from '../components/icons';
import { portal } from '../api/portal';
import { pickDocument } from '../util/image';
import type { AppScreenProps } from '../navigation/types';

/* =============================================================================
 * SURVEYS (build 44: SRV-01 and SRV-02).
 *
 * The council's surveys offered in the app, and any you were invited to.
 * Answered page by page with the same rules the council's public survey page
 * uses; the council's server checks every page again. On an anonymous survey
 * your name is not kept with your answers. Only your own invitations and your
 * own responses are ever shown.
 * ===========================================================================*/
const day = (v?: string | null) => (v ? new Date(`${String(v).slice(0, 10)}T00:00:00`).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const LANG_NAME: Record<string, string> = { en: 'English', zh: '中文', ar: 'العربية', vi: 'Tiếng Việt', el: 'Ελληνικά', it: 'Italiano', ko: '한국어', hi: 'हिन्दी', es: 'Español' };

export function SurveysScreen({ navigation, route }: AppScreenProps<'Surveys'>) {
  const styles = useStyles();
  const [data, setData] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => { try { setError(null); setData(await portal.surveys()); } catch (e: any) { setData({ surveys: [], invitations: [] }); setError(e?.message || 'Could not load the surveys.'); } }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  useEffect(() => { const inv = (route.params as any)?.invitation; if (inv) navigation.navigate('SurveyAnswer', { invitation: inv }); }, [route.params]);
  return (
    <Screen title="Surveys" refreshing={false} onRefresh={load}>
      <Lede>Tell the council how it is doing. Most surveys take a few minutes.</Lede>
      <Banner kind="error">{error}</Banner>
      {data === null ? <Loading label="Loading…" /> : <>
        {(data.invitations || []).length > 0 && <SectionTitle>You were invited</SectionTitle>}
        {(data.invitations || []).map((i: any) => (
          <Card key={i.token} style={styles.block}><Text style={styles.name}>{i.title}</Text>
            <Text style={styles.muted}>Invited {day(i.invitedAt)}{i.closesOn ? `. Closes ${day(i.closesOn)}` : ''}</Text>
            <Button title="Answer" variant="ghost" onPress={() => navigation.navigate('SurveyAnswer', { invitation: i.token, title: i.title })} /></Card>
        ))}
        <SectionTitle>Open surveys</SectionTitle>
        {!(data.surveys || []).length ? <EmptyState icon={<Ionicons name="chatbubbles-outline" size={40} color={colors.brandLight} />} title="No survey open" body="When the council asks for your views in the app, the survey appears here." />
          : (data.surveys || []).map((s: any) => (
            <Card key={s.id} style={styles.block}><Text style={styles.name}>{s.title}</Text>
              {!!s.intro && <Text style={styles.body}>{s.intro}</Text>}
              <Text style={styles.muted}>{s.responseMode === 'authenticated' ? 'Your answers are kept with your account.' : 'Anonymous: your name is not kept with your answers.'}{s.closesOn ? ` Closes ${day(s.closesOn)}.` : ''}</Text>
              {s.answered ? <Text style={styles.done}>You have answered this survey. Thank you.</Text>
                : <Button title={s.resumeToken ? 'Carry on' : 'Answer'} variant="ghost" onPress={() => navigation.navigate('SurveyAnswer', s.resumeToken ? { resume: s.resumeToken, title: s.title } : { surveyId: s.id, title: s.title })} />}
            </Card>))}
      </>}
    </Screen>
  );
}

type Cond = { q: string; op: string; value?: any };
const blank = (v: any) => v == null || v === '' || (Array.isArray(v) && !v.length) || (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length);
function holds(c: Cond, a: Record<string, any>) {
  const v = a[c.q];
  if (c.op === 'answered') return !blank(v); if (c.op === 'not_answered') return blank(v);
  if (c.op === 'eq' || c.op === 'includes') return Array.isArray(v) ? v.map(String).includes(String(c.value)) : String(v ?? '') === String(c.value ?? '');
  if (c.op === 'ne') return Array.isArray(v) ? !v.map(String).includes(String(c.value)) : String(v ?? '') !== String(c.value ?? '');
  if (blank(v)) return false; const x = Number(v); const y = Number(c.value); if (Number.isNaN(x) || Number.isNaN(y)) return false;
  return c.op === 'lt' ? x < y : c.op === 'gt' ? x > y : c.op === 'lte' ? x <= y : x >= y;
}
const groupHolds = (g: any, a: Record<string, any>) => { if (!g) return true; const all = g.all || []; const any = g.any || []; if (!all.length && !any.length) return true; return all.every((c: Cond) => holds(c, a)) && (!any.length || any.some((c: Cond) => holds(c, a))); };

export function SurveyAnswerScreen({ route, navigation }: AppScreenProps<'SurveyAnswer'>) {
  const styles = useStyles();
  const p = route.params || {};
  const [st, setSt] = useState<any | null>(null);
  const [answers, setAnswers] = useState<Record<string, any>>({});
  const [page, setPage] = useState<string | null>(null);
  const [trail, setTrail] = useState<string[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [thanks, setThanks] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const open = async (lang?: string) => {
    setError(null);
    try {
      let s: any;
      if (p.resume || st?.resumeToken) s = await portal.surveyState(st?.resumeToken || p.resume!, lang);
      else if (p.invitation) s = await portal.surveyStartInvitation(p.invitation, lang);
      else s = await portal.surveyStart(p.surveyId!, lang);
      setSt(s); if (!lang) { setAnswers(s.answers || {}); setPage(s.currentPage || s.pages?.[0]?.id || null); }
    } catch (e: any) { setError(e?.message || 'The survey could not be opened.'); }
  };
  useEffect(() => { open(); }, []);
  const single = st?.survey?.layout === 'single';
  const byCode: Record<string, any> = {}; (st?.pages || []).forEach((pg: any) => pg.questions.forEach((q: any) => { byCode[q.code] = q; }));
  const pipe = (t: string) => String(t || '').replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (_m, c) => { const v = answers[c]; return v == null ? '' : Array.isArray(v) ? v.join(', ') : typeof v === 'object' ? (v.address || v.name || '') : String(v); });
  const nextOf = (id: string | null) => {
    const pgs = st?.pages || []; const i = pgs.findIndex((x: any) => x.id === id);
    for (const r of pgs[i]?.skipRules || []) if (groupHolds(r.when, answers)) return r.goto === 'end' ? null : r.goto;
    return pgs[i + 1]?.id || null;
  };
  const path: string[] = []; for (let at = st?.pages?.[0]?.id || null; at && !path.includes(at); at = nextOf(at)) path.push(at);
  const set = (code: string, v: any) => setAnswers((a) => ({ ...a, [code]: v }));
  const shown = single ? path : page ? [page] : [];
  const payload = () => { const out: Record<string, any> = {}; shown.forEach((pid) => (st.pages.find((x: any) => x.id === pid)?.questions || []).forEach((q: any) => { if (groupHolds(q.showIf, answers) && answers[q.code] !== undefined) out[q.code] = answers[q.code]; })); return out; };
  const send = async () => {
    setBusy(true); setError(null);
    try {
      const r = await portal.surveyPage(st.resumeToken, { pageId: single ? 'all' : page!, answers: payload() });
      if (!r.ok) { setErrors(r.errors || {}); setError('Please check the answers marked below.'); return; }
      setErrors({});
      setAnswers((a) => { const o = { ...a }; Object.keys(o).forEach((k) => { if (o[k]?.dataBase64) o[k] = { name: o[k].name, keep: true }; }); return o; });
      if (r.done) { setThanks(r.thanks); return; }
      setTrail((t) => [...t, page!]); setPage(r.nextPage);
    } catch (e: any) { setError(e?.message || 'Your answers could not be sent.'); } finally { setBusy(false); }
  };
  if (thanks) return <Screen title={st?.survey?.title || p.title || 'Survey'}><Card><Text style={styles.name}>Thank you</Text><Text style={styles.body}>{thanks}</Text></Card>
    <Button title="Back to surveys" variant="ghost" onPress={() => navigation.navigate('Surveys')} /></Screen>;
  if (!st) return <Screen title={p.title || 'Survey'}><Banner kind="error">{error}</Banner>{!error && <Loading label="Opening the survey…" />}</Screen>;
  const idx = path.indexOf(page || '');
  return (
    <Screen title={st.survey.title}>
      {(st.survey.languages || []).length > 1 && <View style={styles.block}><FieldLabel>Language</FieldLabel>
        <Select label="Language" value={st.survey.language} options={st.survey.languages.map((l: string) => ({ value: l, label: LANG_NAME[l] || l }))} onChange={(v) => { if (v) open(v); }} /></View>}
      {!!st.survey.intro && idx <= 0 && <Lede>{st.survey.intro}</Lede>}
      {st.survey.showProgress && !single && path.length > 1 && <Text style={styles.muted} accessibilityRole="text">Page {idx + 1} of {path.length}</Text>}
      <Banner kind="error">{error}</Banner>
      {shown.map((pid) => { const pg = st.pages.find((x: any) => x.id === pid); if (!pg) return null; let section: string | null = null; return (
        <View key={pid}>
          {!!pg.title && <SectionTitle>{pipe(pg.title)}</SectionTitle>}
          {!!pg.description && <Text style={styles.body}>{pipe(pg.description)}</Text>}
          {pg.questions.filter((q: any) => groupHolds(q.showIf, answers)).map((q: any) => {
            const head = q.section && q.section !== section ? (section = q.section) : null;
            return <View key={q.id}>{head && <Text style={styles.section}>{head}</Text>}<Question q={q} pipe={pipe} value={answers[q.code]} error={errors[q.code]} onChange={(v) => set(q.code, v)} /></View>;
          })}
        </View>); })}
      <View style={styles.nav}>
        {!single && trail.length > 0 && <Button title="Back" variant="ghost" onPress={() => { setPage(trail[trail.length - 1]); setTrail((t) => t.slice(0, -1)); setErrors({}); }} />}
        <Button title={single || nextOf(page) === null ? 'Send my answers' : 'Next'} busy={busy} onPress={send} />
      </View>
    </Screen>
  );
}

function Question({ q, pipe, value, error, onChange }: { q: any; pipe: (t: string) => string; value: any; error?: string; onChange: (v: any) => void }) {
  const styles = useStyles();
  const prompt = `${pipe(q.prompt)}${q.required ? ' (required)' : ''}`;
  const [locNote, setLocNote] = useState<string | null>(null);
  const radio = (label: string, on: boolean, press: () => void, key: string, wide = true) => (
    <Pressable key={key} accessibilityRole="radio" accessibilityLabel={label} accessibilityState={{ checked: on }} aria-checked={on} onPress={press} style={[wide ? styles.opt : styles.rate, on && styles.optOn]}>
      <Text style={[styles.optText, on && styles.optTextOn]}>{label}</Text>
    </Pressable>);
  let body: React.ReactNode = null;
  if (q.qtype === 'rating' || q.qtype === 'nps') {
    const lo = q.qtype === 'nps' ? 0 : 1; const hi = q.qtype === 'nps' ? 10 : q.scaleMax || 5;
    body = <><View style={styles.scale} accessibilityRole="radiogroup" accessibilityLabel={prompt}>
      {Array.from({ length: hi - lo + 1 }, (_, i) => lo + i).map((n) => radio(String(n), value === n, () => onChange(n), String(n), false))}</View>
      {(q.lowLabel || q.highLabel) && <View style={styles.ends}><Text style={styles.muted}>{lo}: {q.lowLabel || ''}</Text><Text style={styles.muted}>{hi}: {q.highLabel || ''}</Text></View>}</>;
  } else if (q.qtype === 'single') {
    body = <View accessibilityRole="radiogroup" accessibilityLabel={prompt}>{q.options.map((o: any) => radio(o.label, value === o.value, () => onChange(o.value), o.value))}</View>;
  } else if (q.qtype === 'multi') {
    const arr: string[] = Array.isArray(value) ? value : [];
    body = <>{q.options.map((o: any) => <CheckRow key={o.value} label={o.label} value={arr.includes(o.value)} onChange={(on) => onChange(on ? [...arr, o.value] : arr.filter((x) => x !== o.value))} />)}</>;
  } else if (q.qtype === 'matrix') {
    const v = value || {};
    body = <>{q.matrixRows.map((r: any) => <View key={r.value} style={styles.matrixRow}><Text style={styles.label}>{r.label}</Text>
      <View accessibilityRole="radiogroup" accessibilityLabel={r.label} style={styles.wrap}>{q.options.map((o: any) => radio(o.label, v[r.value] === o.value, () => onChange({ ...v, [r.value]: o.value }), o.value, false))}</View></View>)}</>;
  } else if (q.qtype === 'ranking') {
    const order: string[] = Array.isArray(value) && value.length ? value : q.options.map((o: any) => o.value);
    const label = (val: string) => q.options.find((o: any) => o.value === val)?.label || val;
    const mv = (i: number, d: number) => { const a = [...order]; [a[i], a[i + d]] = [a[i + d], a[i]]; onChange(a); };
    if (!Array.isArray(value) || !value.length) setTimeout(() => onChange(order), 0);
    body = <>{order.map((val, i) => <View key={val} style={styles.rankRow}><Text style={styles.rankText}>{i + 1}. {label(val)}</Text>
      <Button title="Up" variant="ghost" disabled={i === 0} accessibilityLabel={`Move ${label(val)} up`} onPress={() => mv(i, -1)} />
      <Button title="Down" variant="ghost" disabled={i === order.length - 1} accessibilityLabel={`Move ${label(val)} down`} onPress={() => mv(i, 1)} /></View>)}</>;
  } else if (q.qtype === 'text') {
    body = <Field accessibilityLabel={prompt} required={q.required} value={value || ''} onChangeText={onChange} multiline error={error} />;
  } else if (q.qtype === 'date') {
    body = <Field accessibilityLabel={prompt} required={q.required} value={value || ''} onChangeText={onChange} placeholder="YYYY-MM-DD" error={error} />;
  } else if (q.qtype === 'file') {
    body = <><Button title={value?.name ? `Attached: ${value.name}. Change it` : 'Attach a photo or PDF'} variant="ghost" onPress={async () => { const f = await pickDocument(); if (f) onChange({ name: f.filename, type: f.contentType, dataBase64: f.dataBase64 }); }} />
      <Text style={styles.muted}>A photo (PNG or JPEG) or a PDF, up to 5 MB.</Text></>;
  } else if (q.qtype === 'location') {
    const v = value || {};
    const locate = () => {
      const geo: any = Platform.OS === 'web' && typeof navigator !== 'undefined' ? (navigator as any).geolocation : null;
      if (!geo) { setLocNote('This device cannot share its location here. Type the address instead.'); return; }
      setLocNote('Finding your location.');
      geo.getCurrentPosition((pos: any) => { onChange({ ...v, lat: pos.coords.latitude, lng: pos.coords.longitude }); setLocNote(`Location recorded: ${pos.coords.latitude.toFixed(5)}, ${pos.coords.longitude.toFixed(5)}`); },
        () => setLocNote('The location could not be found. Type the address instead.'), { timeout: 15000 });
    };
    body = <><Button title="Use my current location" variant="ghost" onPress={locate} />{!!locNote && <Text style={styles.muted} accessibilityLiveRegion="polite">{locNote}</Text>}
      <Field label="Or type the address or describe the place" value={v.address || ''} onChangeText={(t) => onChange({ ...v, address: t })} /></>;
  }
  return (
    <Card style={styles.block}>
      <Text style={styles.q}>{prompt}</Text>
      {!!q.help && <Text style={styles.help}>{pipe(q.help)}</Text>}
      {!!error && !['text', 'date'].includes(q.qtype) && <Text style={styles.err} accessibilityLiveRegion="polite">{error}</Text>}
      {body}
    </Card>
  );
}

const useStyles = makeStyles(() => ({
  block: { marginBottom: spacing(3) },
  name: { ...type.label, color: colors.text, fontSize: fs(16) },
  body: { color: colors.text, fontSize: fs(14), marginTop: spacing(1), marginBottom: spacing(2) },
  muted: { color: colors.textDim, fontSize: fs(13), marginTop: spacing(1) },
  done: { color: colors.text, fontSize: fs(14), marginTop: spacing(2), fontWeight: '700' },
  section: { ...type.h3, color: colors.text, marginTop: spacing(2), marginBottom: spacing(2) },
  q: { ...type.label, color: colors.text, fontSize: fs(15), marginBottom: spacing(2) },
  help: { ...type.small, color: colors.textDim, marginBottom: spacing(2) },
  err: { color: colors.danger, fontSize: fs(14), fontWeight: '700', marginBottom: spacing(2) },
  label: { ...type.body, color: colors.text, marginBottom: spacing(1) },
  opt: { borderWidth: 1, borderColor: colors.line, borderRadius: radius.sm, paddingVertical: 12, paddingHorizontal: 14, marginTop: spacing(2), alignItems: 'center' },
  optOn: { borderColor: colors.brand, backgroundColor: colors.brandDim },
  optText: { ...type.body, color: colors.text },
  optTextOn: { color: colors.brand, fontWeight: '700' },
  rate: { minWidth: 44, height: 44, paddingHorizontal: 6, borderRadius: radius.sm, borderWidth: 1, borderColor: colors.line, alignItems: 'center', justifyContent: 'center' },
  scale: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  ends: { flexDirection: 'row', justifyContent: 'space-between', marginTop: spacing(1) },
  matrixRow: { marginBottom: spacing(3) },
  rankRow: { flexDirection: 'row', alignItems: 'center', gap: 6, borderBottomWidth: 1, borderBottomColor: colors.line, paddingVertical: spacing(1) },
  rankText: { ...type.body, color: colors.text, flex: 1 },
  nav: { flexDirection: 'row', justifyContent: 'space-between', gap: 8, marginBottom: spacing(6) },
}));
