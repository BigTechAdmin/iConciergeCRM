import React, { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, spacing, type, makeStyles, fs } from '../theme';
import { Banner, Button, Card, EmptyState, Field, Lede, Loading, PrivacyNote, SectionTitle } from '../components/ui';
import { FieldLabel, Select } from '../components/inputs';
import { DateField } from '../components/Calendar';
import { Screen } from '../components/Screen';
import { Ionicons } from '../components/icons';
import { useAuth } from '../auth/AuthContext';
import { portal } from '../api/portal';
import type { AppScreenProps } from '../navigation/types';

/* =============================================================================
 * MY LAND TITLES (build 17a).
 *
 * The titles the council's own records link this resident to (a property they
 * hold a role on, or a title they are a registered proprietor of): who holds
 * each one and what is registered against it. From here a resident lodges a
 * dealing on their own title, asks for a title search, and follows both.
 *
 * A search can be asked for on any title, but its certificate is shown here
 * only when the title is the resident's own; for any other title the council
 * sends it. Nobody else's title is ever drawn on this screen.
 * ===========================================================================*/
const KINDS: Array<[string, string]> = [
  ['transfer', 'Transfer'], ['transmission', 'Transmission (on death or bankruptcy)'], ['mortgage', 'Mortgage'], ['discharge_of_mortgage', 'Discharge of mortgage'],
  ['lease', 'Lease'], ['surrender_of_lease', 'Surrender of lease'], ['caveat', 'Caveat'], ['withdrawal_of_caveat', 'Withdrawal of caveat'],
];
const ENDS: Record<string, string> = { discharge_of_mortgage: 'mortgage', surrender_of_lease: 'lease', withdrawal_of_caveat: 'caveat' };
const PARTY: Record<string, string> = { mortgage: 'Mortgagee (the lender)', lease: 'Lessee', caveat: 'Caveator' };
const DSTATUS: Record<string, string> = { lodged: 'Lodged', requisitioned: 'Something to put right', registered: 'Registered', rejected: 'Rejected', withdrawn: 'Withdrawn' };
const day = (v?: string | null) => (v ? new Date(String(v).length > 10 ? v : `${v}T00:00:00`).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const money = (n: any) => `$${Number(n || 0).toFixed(2)}`;

export function LandTitlesScreen({ navigation }: AppScreenProps<'LandTitles'>) {
  const styles = useStyles();
  const { isModuleOn } = useAuth();
  const [titles, setTitles] = useState<any[] | null>(null);
  const [dealings, setDealings] = useState<any[]>([]);
  const [searches, setSearches] = useState<any[]>([]);
  const [fees, setFees] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [step, setStep] = useState<'list' | 'lodge' | 'search'>('list');
  const [titleId, setTitleId] = useState<string | null>(null);
  const [kind, setKind] = useState<string | null>(null);
  const [f, setF] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setError(null);
      const [t, d, s, fe] = await Promise.all([portal.myLandTitles(), portal.myLandDealings(), portal.myLandSearches(), portal.landTitleFees()]);
      setTitles(t); setDealings(d); setSearches(s); setFees(fe);
    } catch (e: any) { setError(e?.message || 'Could not load your land titles.'); setTitles([]); }
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const feeFor = (k: string) => fees.find((x) => x.kind === k);
  const back = () => { setError(null); setStep('list'); setF({}); setKind(null); };

  const lodge = async () => {
    if (!titleId || !kind) { setError('Choose the title and the kind of dealing.'); return; }
    setBusy(true); setError(null);
    try {
      const body: any = { titleId, kind, partyName: f.party, details: f.details, termTo: f.termTo, consideration: f.consideration || null, targetInterestId: ENDS[kind] ? f.target : undefined };
      if (kind === 'transfer' || kind === 'transmission') body.proprietors = [{ name: f.to1 }, ...(f.to2 ? [{ name: f.to2 }] : [])];
      const r = await portal.lodgeLandDealing(body);
      setDone(`${r.label} ${r.dealingNumber} has been lodged. ${r.invoiceNumber ? 'The fee is on your account in My invoices. ' : ''}The council examines it and registers it in turn.`);
      back(); load();
    } catch (e: any) { setError(e?.message || 'The dealing could not be lodged.'); } finally { setBusy(false); }
  };
  const search = async () => {
    if (!String(f.titleRef || '').trim()) { setError('Give the title reference to search.'); return; }
    setBusy(true); setError(null);
    try {
      const r = await portal.requestLandSearch({ titleRef: f.titleRef, purpose: f.purpose });
      setDone(`Search ${r.searchNumber} has been sent to the council.`);
      back(); load();
    } catch (e: any) { setError(e?.message || 'The search could not be sent.'); } finally { setBusy(false); }
  };

  if (step === 'lodge') {
    const t = (titles || []).find((x) => x.id === titleId);
    const targets = ENDS[kind || ''] ? (t?.interests || []).filter((i: any) => i.kind === ENDS[kind || '']) : [];
    const fee = kind ? feeFor(kind) : null;
    return (
      <Screen title="Lodge a dealing" onBack={back} footerNote={<Banner kind="error">{error}</Banner>}
        footer={<View style={styles.row}><Button title="Cancel" variant="ghost" onPress={back} style={styles.fill} /><Button title="Lodge" busy={busy} onPress={lodge} style={styles.fill} /></View>}>
        <Lede>A dealing is usually lodged by a solicitor or conveyancer. If you are lodging it yourself, the council examines it and may ask you to put something right before it is registered.</Lede>
        <FieldLabel required>Title</FieldLabel>
        <Select title="Title" value={titleId} options={(titles || []).map((x) => ({ value: x.id, label: `${x.titleRef}: ${x.landDescription}` }))} onChange={setTitleId} placeholder="Choose your title…" />
        <View style={styles.block}><FieldLabel required>Kind of dealing</FieldLabel>
          <Select title="Kind of dealing" value={kind} options={KINDS.filter(([k]) => feeFor(k)).map(([v, l]) => ({ value: v, label: l }))} onChange={(v) => { setKind(v); setF({}); }} placeholder="Choose…" /></View>
        {!!fee && <Text style={styles.price}>Fee: {money(fee.amount)}</Text>}
        {(kind === 'transfer' || kind === 'transmission') && (<View style={styles.block}>
          <Field label="New registered proprietor" required value={f.to1 || ''} onChangeText={(v) => setF((p) => ({ ...p, to1: v }))} />
          <Field label="Second proprietor, as joint tenant (optional)" value={f.to2 || ''} onChangeText={(v) => setF((p) => ({ ...p, to2: v }))} />
          <Field label="Consideration ($, optional)" value={f.consideration || ''} onChangeText={(v) => setF((p) => ({ ...p, consideration: v }))} keyboardType="numeric" />
        </View>)}
        {!!kind && !!PARTY[kind] && (<View style={styles.block}>
          <Field label={PARTY[kind]} required value={f.party || ''} onChangeText={(v) => setF((p) => ({ ...p, party: v }))} />
          {kind === 'lease' && (<><FieldLabel required>Lease ends</FieldLabel><DateField label="Lease ends" value={f.termTo || null} onChange={(v) => setF((p) => ({ ...p, termTo: v }))} placeholder="DD/MM/YYYY" /></>)}
          <Field label="Details" value={f.details || ''} onChangeText={(v) => setF((p) => ({ ...p, details: v }))} multiline />
        </View>)}
        {!!kind && !!ENDS[kind] && (<View style={styles.block}>
          <FieldLabel required>The {ENDS[kind]} it ends</FieldLabel>
          <Select title={`The ${ENDS[kind]} it ends`} value={f.target || null} options={targets.map((i: any) => ({ value: i.id, label: `${i.partyName}${i.registeredBy ? ` (${i.registeredBy})` : ''}` }))} onChange={(v) => setF((p) => ({ ...p, target: v || '' }))} placeholder={targets.length ? 'Choose…' : `There is no ${ENDS[kind]} on this title`} />
        </View>)}
        <PrivacyNote>Only you and the council staff who look after the land titles register see what you lodge.</PrivacyNote>
      </Screen>
    );
  }
  if (step === 'search') {
    const fee = feeFor('search');
    return (
      <Screen title="Search a title" onBack={back} footerNote={<Banner kind="error">{error}</Banner>}
        footer={<View style={styles.row}><Button title="Cancel" variant="ghost" onPress={back} style={styles.fill} /><Button title="Send" busy={busy} onPress={search} style={styles.fill} /></View>}>
        <Lede>Ask for a search of a title on the register. For one of your own titles the certificate appears here once it is issued; for anyone else’s title the council sends it to you.</Lede>
        {!!fee && <Text style={styles.price}>Fee: {money(fee.amount)}</Text>}
        <Field label="Title reference" required value={f.titleRef || ''} onChangeText={(v) => setF((p) => ({ ...p, titleRef: v }))} placeholder="For example Portion 44a" />
        <Field label="What it is for (optional)" value={f.purpose || ''} onChangeText={(v) => setF((p) => ({ ...p, purpose: v }))} />
      </Screen>
    );
  }

  return (
    <Screen title="My land titles" refreshing={false} onRefresh={load}>
      <Lede>The titles the council’s register links to you: who holds each one and what is registered against it.</Lede>
      <Banner kind="success">{done}</Banner>
      <Banner kind="error">{error}</Banner>
      <View style={styles.row}>
        {(titles || []).length > 0 && <Button title="Lodge a dealing" onPress={() => { setDone(null); setTitleId((titles || [])[0]?.id || null); setStep('lodge'); }} style={styles.fill} />}
        {!!feeFor('search') && <Button title="Search a title" variant="ghost" onPress={() => { setDone(null); setStep('search'); }} style={styles.fill} />}
      </View>
      {titles === null ? <Loading label="Loading your titles…" /> : titles.length === 0 ? (
        <EmptyState icon={<Ionicons name="document-text-outline" size={40} color={colors.brandLight} />} title="No titles are linked to you"
          body="A title shows here when the council’s register records you as its proprietor, or links you to its property. If one is missing, contact the council." />
      ) : titles.map((t) => (
        <Card key={t.id} style={styles.block}>
          <Text style={styles.name}>{t.titleRef}</Text>
          <Text style={styles.muted}>{t.landDescription}{t.address ? ` · ${t.address}` : ''}</Text>
          <Text style={styles.body}>Registered proprietors: {t.proprietors.map((p: any) => `${p.name}${p.share !== 'Whole' ? ` (${p.share})` : ''}`).join(', ') || 'none recorded'}</Text>
          <Text style={styles.body}>Registered against it: {t.interests.length ? t.interests.map((i: any) => `${i.kind} to ${i.partyName}`).join('; ') : 'nothing'}</Text>
          {t.pendingDealings.length > 0 && <Text style={styles.body}>Waiting to be registered: {t.pendingDealings.map((d: any) => `${d.label} ${d.dealingNumber}`).join(', ')}</Text>}
        </Card>
      ))}
      {dealings.length > 0 && <SectionTitle>Dealings you lodged</SectionTitle>}
      {dealings.map((d) => (
        <Card key={d.id} style={styles.block}>
          <View style={styles.rowBetween}><Text style={styles.name}>{d.label} {d.dealingNumber}</Text><Text style={styles.status}>{DSTATUS[d.status] || d.status}</Text></View>
          <Text style={styles.muted}>Title {d.titleRef} · lodged {day(d.lodgedAt)}</Text>
          {!!d.requisitionNote && d.status === 'requisitioned' && <Text style={styles.body}>The council asks: {d.requisitionNote}</Text>}
          {!!d.decisionNote && d.status === 'rejected' && <Text style={styles.body}>The council said: {d.decisionNote}</Text>}
          {!!d.invoiceNumber && <Text style={styles.body}>Fee invoice {d.invoiceNumber}: {Number(d.invoiceBalance) > 0.005 ? `${money(d.invoiceBalance)} owing` : 'paid'}{Number(d.invoiceBalance) > 0.005 && isModuleOn('invoices') ? '' : ''}</Text>}
          {['lodged', 'requisitioned'].includes(d.status) && <Button title="Withdraw" variant="ghost" onPress={async () => { try { await portal.withdrawLandDealing(d.id); load(); } catch (e: any) { setError(e?.message || 'It could not be withdrawn.'); } }} />}
        </Card>
      ))}
      {searches.length > 0 && <SectionTitle>Searches you asked for</SectionTitle>}
      {searches.map((s) => (
        <Card key={s.id} style={styles.block}>
          <View style={styles.rowBetween}><Text style={styles.name}>Search {s.searchNumber}</Text><Text style={styles.status}>{s.status === 'requested' ? 'With the council' : s.status === 'issued' ? 'Issued' : 'Refused'}</Text></View>
          <Text style={styles.muted}>Title {s.titleRefAsked} · asked {day(s.createdAt)}</Text>
          {s.sentByCouncil && <Text style={styles.body}>The certificate has been issued and the council will send it to you.</Text>}
          {!!s.certificate && (<View style={styles.cert}>
            <Text style={styles.body}>As at {day(s.certificate.asAt)}: {s.certificate.landDescription}</Text>
            <Text style={styles.body}>Proprietors: {s.certificate.proprietors.map((p: any) => p.name).join(', ')}</Text>
            <Text style={styles.body}>Interests: {s.certificate.interests.length ? s.certificate.interests.map((i: any) => `${i.kind} to ${i.partyName}`).join('; ') : 'none'}</Text>
          </View>)}
          {!!s.decisionNote && s.status === 'refused' && <Text style={styles.body}>The council said: {s.decisionNote}</Text>}
        </Card>
      ))}
      {dealings.some((d) => Number(d.invoiceBalance) > 0.005) && isModuleOn('invoices') && <Button title="Pay in My invoices" variant="ghost" onPress={() => navigation.navigate('MyInvoices')} />}
    </Screen>
  );
}

const useStyles = makeStyles(() => ({
  block: { marginTop: spacing(3) },
  row: { flexDirection: 'row', gap: 10, marginTop: spacing(2) },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  fill: { flex: 1 },
  name: { ...type.body, fontWeight: '700', color: colors.text, flexShrink: 1 },
  muted: { ...type.small, color: colors.textDim, marginTop: 2 },
  body: { ...type.body, color: colors.text, marginTop: 4 },
  status: { color: colors.brand, fontWeight: '700', fontSize: fs(12.5) },
  price: { color: colors.brand, fontWeight: '600', fontSize: fs(13), marginTop: 6 },
  cert: { marginTop: spacing(2), borderWidth: 1, borderColor: colors.line, borderRadius: radius.md, padding: spacing(2) },
}));
