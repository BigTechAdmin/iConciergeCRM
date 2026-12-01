import React, { useCallback, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, spacing, type, makeStyles, fs } from '../theme';
import { Banner, Button, Card, EmptyState, Lede, Loading, SectionTitle } from '../components/ui';
import { Screen } from '../components/Screen';
import { Ionicons } from '../components/icons';
import { portal } from '../api/portal';
import type { AppScreenProps } from '../navigation/types';

/* =============================================================================
 * MY LICENCE (build 18b).
 *
 * The resident's own driver licence (classes, expiry, conditions, the demerit
 * points counting, any suspension) and photo identity card, and renewing the
 * licence in the app. A renewal follows the counter's rule: it needs a recent
 * passed eyesight check, and runs from the current expiry.
 * ===========================================================================*/
const day = (v?: string | null) => (v ? new Date(`${String(v).slice(0, 10)}T00:00:00`).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const money = (n: any) => `$${Number(n || 0).toFixed(2)}`;
const STATUS: Record<string, string> = { current: 'Current', suspended: 'Suspended', disqualified: 'Disqualified', cancelled: 'Cancelled', expired: 'Expired' };

export function MyLicenceScreen(_props: AppScreenProps<'MyLicence'>) {
  const styles = useStyles();
  const [data, setData] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [renewing, setRenewing] = useState(false);
  const [years, setYears] = useState(5);
  const [quote, setQuote] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => { try { setError(null); setData(await portal.myLicence()); } catch (e: any) { setData({ licence: null, photoCard: null }); setError(e?.message || 'Could not load your licence.'); } }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const pick = async (y: number) => { setYears(y); setQuote(null); setError(null); try { setQuote(await portal.licenceQuote(y)); } catch (e: any) { setError(e?.message || 'Could not work out the renewal.'); } };
  const renew = async () => {
    setBusy(true); setError(null);
    try { const r = await portal.renewLicence(years); setDone(`Your licence is renewed to ${day(r.renewedTo)}. The fee is on your account in My invoices. Your new card is printed at the council.`); setRenewing(false); load(); }
    catch (e: any) { setError(e?.message || 'The renewal could not be made.'); } finally { setBusy(false); }
  };

  if (renewing) {
    return (
      <Screen title="Renew my licence" onBack={() => setRenewing(false)} footerNote={<Banner kind="error">{error}</Banner>}
        footer={<View style={styles.row}><Button title="Cancel" variant="ghost" onPress={() => setRenewing(false)} style={styles.fill} /><Button title="Renew" busy={busy} disabled={!quote?.canRenew} onPress={renew} style={styles.fill} /></View>}>
        <Lede>Choose how long to renew for. The renewal runs from your current expiry, so renewing early loses nothing.</Lede>
        <View style={styles.terms}>{[5, 3, 1].map((y) => (
          <Pressable key={y} accessibilityRole="button" accessibilityState={{ selected: years === y }} aria-selected={years === y} onPress={() => pick(y)} style={[styles.term, years === y && styles.termOn]}>
            <Text style={[styles.termText, years === y && styles.onBrand]}>{y} year{y === 1 ? '' : 's'}</Text></Pressable>))}</View>
        {quote && (<Card style={styles.block}>
          <Text style={styles.body}>Renewed to {day(quote.renewTo)}</Text><Text style={styles.price}>{money(quote.fee)}</Text>
          {quote.eyesightOk ? <Text style={styles.muted}>Relies on your eyesight check on {day(quote.eyesightOn)}.</Text>
            : <Text style={styles.bad}>An eyesight check in the last {quote.eyesightDays} days is needed first. Please book one with the council.</Text>}
        </Card>)}
      </Screen>
    );
  }
  const lic = data?.licence, pc = data?.photoCard;
  return (
    <Screen title="My licence" refreshing={false} onRefresh={load}>
      <Banner kind="success">{done}</Banner>
      <Banner kind="error">{error}</Banner>
      {data === null ? <Loading label="Loading your licence…" /> : !lic && !pc ? (
        <EmptyState icon={<Ionicons name="id-card-outline" size={40} color={colors.brandLight} />} title="No licence or photo card is recorded for you"
          body="Driver licences and photo identity cards are issued at the council, after the tests or the proof of identity check." />
      ) : null}
      {!!lic && (<Card style={styles.block}>
        <View style={styles.rowBetween}><Text style={styles.name}>Driver licence {lic.licenceNumber}</Text><Text style={[styles.status, lic.status !== 'current' && styles.badText]}>{STATUS[lic.status] || lic.status}</Text></View>
        <Text style={styles.body}>Classes: {lic.classes.map((c: any) => `${c.classCode} (${c.label})`).join(', ')}</Text>
        <Text style={styles.body}>{lic.status === 'expired' ? 'Expired' : 'Expires'} {day(lic.expiresOn)}</Text>
        {!!lic.conditions && <Text style={styles.body}>Conditions: {lic.conditions}</Text>}
        <Text style={styles.body}>Demerit points counting: {lic.points}</Text>
        {lic.suspensions.map((s: any, i: number) => <Text key={i} style={styles.bad}>Suspended from {day(s.fromDate)}{s.toDate ? ` to ${day(s.toDate)}` : ''}: {s.reason}</Text>)}
        {['current', 'expired'].includes(lic.status) && <Button title="Renew my licence" onPress={() => { setDone(null); setRenewing(true); pick(5); }} />}
      </Card>)}
      {!!pc && (<><SectionTitle>Photo identity card</SectionTitle><Card style={styles.block}>
        <View style={styles.rowBetween}><Text style={styles.name}>Card {pc.cardNumber}</Text><Text style={styles.status}>{pc.status === 'current' ? 'Current' : pc.status}</Text></View>
        <Text style={styles.body}>Expires {day(pc.expiresOn)}</Text>
      </Card></>)}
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
  bad: { ...type.body, color: colors.danger, marginTop: 4 },
  badText: { color: colors.danger },
  status: { color: colors.brand, fontWeight: '700', fontSize: fs(12.5) },
  price: { color: colors.brand, fontWeight: '700', fontSize: fs(16), marginTop: 6 },
  terms: { flexDirection: 'row', gap: 8, marginTop: spacing(2) },
  term: { borderWidth: 1, borderColor: colors.brand, borderRadius: radius.sm, paddingHorizontal: 14, paddingVertical: 8 },
  termOn: { backgroundColor: colors.brand },
  termText: { color: colors.brand, fontWeight: '600' },
  onBrand: { color: colors.onBrand },
}));
