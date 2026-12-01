import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, spacing, type, makeStyles, fs } from '../theme';
import { Banner, Button, Card, EmptyState, Lede, Loading, SectionTitle } from '../components/ui';
import { Screen } from '../components/Screen';
import { Ionicons } from '../components/icons';
import { portal } from '../api/portal';
import type { AppScreenProps } from '../navigation/types';

/* =============================================================================
 * MY BUSINESS (build 19a).
 *
 * The resident's own business names and liquor licences. They can check a name
 * is free (told yes or no, never who holds it), apply for one (an officer
 * decides), and renew a name or licence they hold. Open breaches on a licence
 * are shown so they know what to put right and by when.
 * ===========================================================================*/
const day = (v?: string | null) => (v ? new Date(`${String(v).slice(0, 10)}T00:00:00`).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const NSTATUS: Record<string, string> = { pending: 'Waiting for the council', registered: 'Registered', lapsed: 'Lapsed', cancelled: 'Cancelled', refused: 'Refused' };
const LSTATUS: Record<string, string> = { current: 'Current', suspended: 'Suspended', cancelled: 'Cancelled', expired: 'Expired', surrendered: 'Surrendered' };
const KINDS: Array<[string, string]> = [['individual', 'Just me'], ['partnership', 'Partnership'], ['company', 'Company'], ['trust', 'Trust'], ['association', 'Association'], ['other', 'Other']];

export function MyBusinessScreen(_props: AppScreenProps<'MyBusiness'>) {
  const styles = useStyles();
  const [data, setData] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);
  const [name, setName] = useState(''); const [kind, setKind] = useState(''); const [activity, setActivity] = useState(''); const [years, setYears] = useState(3);
  const [free, setFree] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => { try { setError(null); setData(await portal.myBusiness()); } catch (e: any) { setData({ names: [], licences: [] }); setError(e?.message || 'Could not load your business records.'); } }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  useEffect(() => {
    if (name.trim().length < 2) { setFree(null); return; }
    const t = setTimeout(() => portal.businessNameAvailable(name).then((r: any) => setFree(!!r.available)).catch(() => setFree(null)), 350);
    return () => clearTimeout(t);
  }, [name]);
  const apply = async () => {
    setBusy(true); setError(null);
    try { const r = await portal.applyBusinessName({ name, entityType: kind, activity, termYears: years }); setDone(`Your application for “${r.name}” (${r.regNumber}) is with the council. You will see the decision here.`); setApplying(false); setName(''); setKind(''); setActivity(''); load(); }
    catch (e: any) { setError(e?.message || 'The application could not be made.'); } finally { setBusy(false); }
  };
  const renewName = async (n: any) => {
    setError(null); setDone(null);
    try { const r = await portal.renewBusinessName(n.id, 3); setDone(`“${n.name}” is renewed to ${day(r.renewedTo)}. The fee is on your account in My invoices.`); load(); }
    catch (e: any) { setError(e?.message || 'The renewal could not be made.'); }
  };
  const renewLicence = async (l: any) => {
    setError(null); setDone(null);
    try { const r = await portal.renewLiquorLicence(l.id); setDone(`Licence ${l.licenceNumber} is renewed to ${day(r.renewedTo)}. The fee is on your account in My invoices.`); load(); }
    catch (e: any) { setError(e?.message || 'The renewal could not be made.'); }
  };

  if (applying) {
    return (
      <Screen title="New business name" onBack={() => setApplying(false)} footerNote={<Banner kind="error">{error}</Banner>}
        footer={<View style={styles.row}><Button title="Cancel" variant="ghost" onPress={() => setApplying(false)} style={styles.fill} /><Button title="Apply" busy={busy} disabled={!name.trim() || !kind || free === false} onPress={apply} style={styles.fill} /></View>}>
        <Lede>Check the name is free, then apply. An officer looks at every application, and the fee is raised once the name is registered.</Lede>
        <Text style={styles.label}>Business name</Text>
        <TextInput accessibilityLabel="Business name" style={styles.input} value={name} onChangeText={setName} placeholder="For example Pine Valley Tours" placeholderTextColor={colors.textDim} />
        {free === true && <Text style={styles.ok}>This name is free.</Text>}
        {free === false && <Text style={styles.bad}>This name, or one very like it, is already taken. Please choose another.</Text>}
        <Text style={styles.label}>Who is the business</Text>
        <View style={styles.chips}>{KINDS.map(([v, l]) => (
          <Pressable key={v} accessibilityRole="button" accessibilityState={{ selected: kind === v }} aria-selected={kind === v} onPress={() => setKind(v)} style={[styles.chip, kind === v && styles.chipOn]}>
            <Text style={[styles.chipText, kind === v && styles.onBrand]}>{l}</Text></Pressable>))}</View>
        <Text style={styles.label}>What the business does</Text>
        <TextInput accessibilityLabel="What the business does" style={styles.input} value={activity} onChangeText={setActivity} />
        <Text style={styles.label}>For how long</Text>
        <View style={styles.chips}>{[3, 1].map((y) => (
          <Pressable key={y} accessibilityRole="button" accessibilityState={{ selected: years === y }} aria-selected={years === y} onPress={() => setYears(y)} style={[styles.chip, years === y && styles.chipOn]}>
            <Text style={[styles.chipText, years === y && styles.onBrand]}>{y} year{y === 1 ? '' : 's'}</Text></Pressable>))}</View>
      </Screen>
    );
  }
  const names = data?.names || [], licences = data?.licences || [];
  return (
    <Screen title="My business" refreshing={false} onRefresh={load}>
      <Banner kind="success">{done}</Banner>
      <Banner kind="error">{error}</Banner>
      <Button title="Apply for a business name" onPress={() => { setDone(null); setError(null); setApplying(true); }} />
      {data === null ? <Loading label="Loading your business records…" /> : !names.length && !licences.length ? (
        <EmptyState icon={<Ionicons name="briefcase-outline" size={40} color={colors.brandLight} />} title="No business names or liquor licences are recorded for you"
          body="You can apply for a business name here. Liquor licences are issued at the council." />
      ) : null}
      {!!names.length && <SectionTitle>Business names</SectionTitle>}
      {names.map((n: any) => (<Card key={n.id} style={styles.block}>
        <View style={styles.rowBetween}><Text style={styles.name}>{n.name}</Text><Text style={[styles.status, ['refused', 'lapsed', 'cancelled'].includes(n.status) && styles.badText]}>{NSTATUS[n.status] || n.status}</Text></View>
        <Text style={styles.muted}>{n.regNumber}</Text>
        {!!n.renewBy && <Text style={styles.body}>Renew by {day(n.renewBy)}</Text>}
        {n.status === 'refused' && !!n.decisionNote && <Text style={styles.body}>Reason: {n.decisionNote}</Text>}
        {['registered', 'lapsed'].includes(n.status) && <Button title="Renew for 3 years" variant="ghost" onPress={() => renewName(n)} />}
      </Card>))}
      {!!licences.length && <SectionTitle>Liquor licences</SectionTitle>}
      {licences.map((l: any) => (<Card key={l.id} style={styles.block}>
        <View style={styles.rowBetween}><Text style={styles.name}>{l.licenceNumber} · {l.classLabel}</Text><Text style={[styles.status, l.status !== 'current' && styles.badText]}>{LSTATUS[l.status] || l.status}</Text></View>
        <Text style={styles.body}>{l.premises}</Text>
        {l.status !== 'current' && !!l.statusNote && <Text style={styles.bad}>Reason: {l.statusNote}</Text>}
        <Text style={styles.body}>{l.status === 'expired' ? 'Expired' : 'Expires'} {day(l.expiresOn)}</Text>
        {!!l.nominee && <Text style={styles.body}>Approved manager: {l.nominee}</Text>}
        {!!l.tradingHours && <Text style={styles.body}>Trading hours: {l.tradingHours}</Text>}
        {l.conditions.map((c: string, i: number) => <Text key={i} style={styles.muted}>Condition: {c}</Text>)}
        {l.openBreaches.map((b: any, i: number) => <Text key={i} style={styles.bad}>To put right by {day(b.rectifyBy)}: {b.findings} (inspection {day(b.inspectedOn)})</Text>)}
        {['current', 'expired'].includes(l.status) && <Button title="Renew for a year" variant="ghost" onPress={() => renewLicence(l)} />}
      </Card>))}
    </Screen>
  );
}

const useStyles = makeStyles(() => ({
  block: { marginTop: spacing(3) },
  row: { flexDirection: 'row', gap: 10 },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  fill: { flex: 1 },
  name: { ...type.body, fontWeight: '700', color: colors.text, flexShrink: 1 },
  muted: { ...type.small, color: colors.textDim, marginTop: 4 },
  body: { ...type.body, color: colors.text, marginTop: 4 },
  ok: { ...type.body, color: colors.success, marginTop: 4 },
  bad: { ...type.body, color: colors.danger, marginTop: 4 },
  badText: { color: colors.danger },
  status: { color: colors.brand, fontWeight: '700', fontSize: fs(12.5) },
  label: { ...type.small, color: colors.textDim, marginTop: spacing(3), fontWeight: '600' },
  input: { borderWidth: 1, borderColor: colors.line, borderRadius: radius.sm, paddingHorizontal: 12, paddingVertical: 10, marginTop: 6, color: colors.text, fontSize: fs(15) },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: spacing(2) },
  chip: { borderWidth: 1, borderColor: colors.brand, borderRadius: radius.sm, paddingHorizontal: 14, paddingVertical: 8 },
  chipOn: { backgroundColor: colors.brand },
  chipText: { color: colors.brand, fontWeight: '600' },
  onBrand: { color: colors.onBrand },
}));
