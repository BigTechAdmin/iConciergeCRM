import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, spacing, type, makeStyles, fs } from '../theme';
import { Banner, Button, Card, EmptyState, Field, Lede, Loading, SectionTitle } from '../components/ui';
import { CheckRow } from '../components/inputs';
import { DateField } from '../components/Calendar';
import { Screen } from '../components/Screen';
import { Ionicons } from '../components/icons';
import { portal } from '../api/portal';
import type { AppScreenProps } from '../navigation/types';

/* =============================================================================
 * CARGO, LANDINGS AND RADIO (build 20b).
 *
 * Booking cargo to go out on a coming ship call (the app shows the vessel and
 * the day, never anyone else's cargo), the resident's own consignments and
 * their charges, the landings charged to them as an aircraft operator, and
 * booking a community radio advertisement (priced before it is sent; the
 * council approves the script before it goes to air).
 * ===========================================================================*/
const day = (v?: string | null) => (v ? new Date(`${String(v).slice(0, 10)}T00:00:00`).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const money = (n: any) => `$${Number(n || 0).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const CONS: Record<string, string> = { booked: 'Booked', handled: 'Handled', short_shipped: 'Short shipped', cancelled: 'Cancelled' };
const RAD: Record<string, string> = { requested: 'Waiting for approval', approved: 'Approved', declined: 'Declined', cancelled: 'Cancelled' };
const SLOTS: Array<[string, string]> = [['breakfast', 'Breakfast'], ['daytime', 'Daytime'], ['drive', 'Drive']];

export function MyEnterpriseServicesScreen(_props: AppScreenProps<'MyEnterpriseServices'>) {
  const styles = useStyles();
  const [data, setData] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [mode, setMode] = useState<'' | 'cargo' | 'radio'>('');
  const [calls, setCalls] = useState<any[] | null>(null); const [call, setCall] = useState('');
  const [desc, setDesc] = useState(''); const [tonnes, setTonnes] = useState(''); const [cbm, setCbm] = useState(''); const [dg, setDg] = useState(false);
  const [slot, setSlot] = useState(''); const [spots, setSpots] = useState('2'); const [from, setFrom] = useState<string | null>(null); const [to, setTo] = useState<string | null>(null); const [script, setScript] = useState('');
  const [quote, setQuote] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => { try { setError(null); setData(await portal.myEnterpriseServices()); } catch (e: any) { setData({ consignments: [], landings: [], radio: [] }); setError(e?.message || 'Could not load your records.'); } }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  useEffect(() => {
    if (mode !== 'radio' || !slot || !from || !to) { setQuote(null); return; }
    portal.quoteRadioAd({ slot, spotsPerDay: Number(spots), startDate: from, endDate: to }).then((q: any) => { setQuote(q); setError(null); }).catch((e: any) => { setQuote(null); setError(e?.message || 'Could not price the booking.'); });
  }, [mode, slot, spots, from, to]);
  const back = () => { setMode(''); setError(null); };
  const startCargo = async () => { setDone(null); setError(null); setCall(''); setDesc(''); setTonnes(''); setCbm(''); setDg(false); setCalls(null); setMode('cargo'); try { setCalls(await portal.openShipCalls()); } catch (e: any) { setCalls([]); setError(e?.message || 'Could not load the coming ship calls.'); } };
  const bookCargo = async () => {
    setBusy(true); setError(null);
    try { await portal.bookCargo(call, { description: desc, tonnes: Number(tonnes || 0), cubicMetres: Number(cbm || 0), dangerous: dg }); setDone('Your cargo is booked. It is charged by the freight tonne once the ship has been worked.'); setMode(''); load(); }
    catch (e: any) { setError(e?.message || 'The cargo could not be booked.'); } finally { setBusy(false); }
  };
  const bookAd = async () => {
    setBusy(true); setError(null);
    try { const r = await portal.bookRadioAd({ slot, spotsPerDay: Number(spots), startDate: from, endDate: to, script }); setDone(`Your booking ${r.bookingNumber} is with the station. Once the script is approved, ${money(r.charge)} plus GST goes on your account.`); setMode(''); load(); }
    catch (e: any) { setError(e?.message || 'The booking could not be made.'); } finally { setBusy(false); }
  };
  const cancelCargo = async (x: any) => { setError(null); setDone(null); try { await portal.cancelCargo(x.id); setDone(`Consignment ${x.consignmentNumber} is cancelled.`); load(); } catch (e: any) { setError(e?.message || 'It could not be cancelled.'); } };
  const cancelAd = async (b: any) => { setError(null); setDone(null); try { await portal.cancelRadioAd(b.id); setDone(`Booking ${b.bookingNumber} is cancelled.`); load(); } catch (e: any) { setError(e?.message || 'It could not be cancelled.'); } };

  if (mode === 'cargo') {
    return (
      <Screen title="Ship cargo out" onBack={back} footerNote={<Banner kind="error">{error}</Banner>}
        footer={<View style={styles.row}><Button title="Cancel" variant="ghost" onPress={back} style={styles.fill} /><Button title="Book" busy={busy} disabled={!call || !desc.trim() || (!Number(tonnes) && !Number(cbm))} onPress={bookCargo} style={styles.fill} /></View>}>
        <Lede>Choose the ship, then describe the cargo. It is charged on the greater of its weight in tonnes and its size in cubic metres.</Lede>
        {calls === null ? <Loading label="Loading…" /> : calls.length === 0 ? <Text style={styles.muted}>No ship calls are open for bookings just now.</Text> : (
          <View style={styles.chips}>{calls.map((c: any) => (
            <Pressable key={c.id} accessibilityRole="button" accessibilityState={{ selected: call === c.id }} aria-selected={call === c.id} onPress={() => setCall(c.id)} style={[styles.chip, call === c.id && styles.chipOn]}>
              <Text style={[styles.chipText, call === c.id && styles.onBrand]}>{c.vessel}, {day(c.callDate)}</Text></Pressable>))}</View>)}
        <Field label="What the cargo is" required value={desc} onChangeText={setDesc} />
        <Field label="Weight in tonnes" keyboardType="numeric" value={tonnes} onChangeText={setTonnes} />
        <Field label="Size in cubic metres" keyboardType="numeric" value={cbm} onChangeText={setCbm} />
        <CheckRow label="This includes dangerous goods" value={dg} onChange={setDg} />
      </Screen>
    );
  }
  if (mode === 'radio') {
    return (
      <Screen title="Radio advert" onBack={back} footerNote={<Banner kind="error">{error}</Banner>}
        footer={<View style={styles.row}><Button title="Cancel" variant="ghost" onPress={back} style={styles.fill} /><Button title="Book" busy={busy} disabled={!quote || !script.trim()} onPress={bookAd} style={styles.fill} /></View>}>
        <Lede>Choose when it plays and how often, and write it as it is to be read. The station approves the script before it goes to air.</Lede>
        <Text style={styles.label}>Time slot</Text>
        <View style={styles.chips}>{SLOTS.map(([v, l]) => (
          <Pressable key={v} accessibilityRole="button" accessibilityState={{ selected: slot === v }} aria-selected={slot === v} onPress={() => setSlot(v)} style={[styles.chip, slot === v && styles.chipOn]}>
            <Text style={[styles.chipText, slot === v && styles.onBrand]}>{l}</Text></Pressable>))}</View>
        <Field label="Spots a day" keyboardType="numeric" value={spots} onChangeText={setSpots} />
        <DateField label="First day" value={from} onChange={setFrom} placeholder="DD/MM/YYYY" />
        <DateField label="Last day" value={to} onChange={setTo} placeholder="DD/MM/YYYY" />
        {quote && <Card style={styles.block}><Text style={styles.body}>{quote.totalSpots} spots over {quote.days} day{quote.days === 1 ? '' : 's'}</Text><Text style={styles.price}>{money(quote.charge)} plus GST</Text></Card>}
        <Field label="Your advertisement, as it is to be read" required multiline value={script} onChangeText={setScript} />
      </Screen>
    );
  }
  const cons = data?.consignments || [], landings = data?.landings || [], radio = data?.radio || [];
  return (
    <Screen title="Cargo, air and radio" refreshing={false} onRefresh={load}>
      <Banner kind="success">{done}</Banner>
      <Banner kind="error">{error}</Banner>
      <Button title="Ship cargo out" onPress={startCargo} />
      <Button title="Advertise on community radio" variant="ghost" onPress={() => { setDone(null); setError(null); setSlot(''); setSpots('2'); setFrom(null); setTo(null); setScript(''); setMode('radio'); }} />
      {data === null ? <Loading label="Loading…" /> : !cons.length && !landings.length && !radio.length ? (
        <EmptyState icon={<Ionicons name="boat-outline" size={40} color={colors.brandLight} />} title="Nothing yet" body="Cargo you send or receive by lighter, landings charged to you, and your radio advertisements will show here." />
      ) : null}
      {!!cons.length && <SectionTitle>My cargo</SectionTitle>}
      {cons.map((x: any) => (<Card key={x.id} style={styles.block}>
        <View style={styles.rowBetween}><Text style={styles.name}>{x.consignmentNumber} {x.direction === 'inbound' ? 'landed' : 'shipped'}</Text><Text style={[styles.status, x.status === 'cancelled' && styles.badText]}>{CONS[x.status] || x.status}</Text></View>
        <Text style={styles.body}>{x.description}, {x.freightTonnes} freight tonnes</Text>
        <Text style={styles.muted}>{x.vessel}, {day(x.callDate)}{x.charge != null ? `, charged ${money(x.charge)} plus GST` : ''}</Text>
        {!!x.callNote && <Text style={styles.bad}>The ship call was cancelled: {x.callNote}</Text>}
        {x.status === 'booked' && x.callStatus === 'scheduled' && x.direction === 'outbound' && <Button title="Cancel this booking" variant="ghost" onPress={() => cancelCargo(x)} />}
      </Card>))}
      {!!landings.length && <SectionTitle>Landings</SectionTitle>}
      {landings.map((m: any, i: number) => (<Card key={i} style={styles.block}>
        <View style={styles.rowBetween}><Text style={styles.name}>{m.registration}, {day(m.landedOn)}</Text><Text style={styles.status}>{m.status === 'on_ground' ? 'On the ground' : 'Departed'}</Text></View>
        {m.landingCharge != null && <Text style={styles.body}>Landing {money(m.landingCharge)}{m.parkingCharge ? `, parking ${m.parkingDays} day${m.parkingDays === 1 ? '' : 's'} ${money(m.parkingCharge)}` : ''} (plus GST)</Text>}
      </Card>))}
      {!!radio.length && <SectionTitle>Radio advertisements</SectionTitle>}
      {radio.map((b: any) => (<Card key={b.id} style={styles.block}>
        <View style={styles.rowBetween}><Text style={styles.name}>{b.bookingNumber}, {b.slotLabel}</Text><Text style={[styles.status, b.status === 'declined' && styles.badText]}>{RAD[b.status] || b.status}</Text></View>
        <Text style={styles.body}>{day(b.startDate)} to {day(b.endDate)}, {b.spotsPerDay} a day ({b.totalSpots} spots, {money(b.charge)} plus GST)</Text>
        <Text style={styles.muted}>{b.script}</Text>
        {!!b.statusNote && b.status !== 'requested' && <Text style={styles.body}>{b.status === 'declined' ? 'Reason' : 'Note'}: {b.statusNote}</Text>}
        {b.status === 'requested' && <Button title="Cancel this booking" variant="ghost" onPress={() => cancelAd(b)} />}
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
  bad: { ...type.body, color: colors.danger, marginTop: 4 },
  badText: { color: colors.danger },
  status: { color: colors.brand, fontWeight: '700', fontSize: fs(12.5) },
  price: { color: colors.brand, fontWeight: '700', fontSize: fs(16), marginTop: 6 },
  label: { ...type.small, color: colors.textDim, marginTop: spacing(3), fontWeight: '600' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: spacing(2) },
  chip: { borderWidth: 1, borderColor: colors.brand, borderRadius: radius.sm, paddingHorizontal: 14, paddingVertical: 8 },
  chipOn: { backgroundColor: colors.brand },
  chipText: { color: colors.brand, fontWeight: '600' },
  onBrand: { color: colors.onBrand },
}));
