import React, { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { colors, spacing, type, makeStyles, fs } from '../theme';
import { Banner, Button, Card, EmptyState, Field, Lede, Loading, SectionTitle } from '../components/ui';
import { CheckRow } from '../components/inputs';
import { Screen } from '../components/Screen';
import { Ionicons } from '../components/icons';
import { portal } from '../api/portal';
import { useAuth } from '../auth/AuthContext';
import type { AppScreenProps } from '../navigation/types';

/* =============================================================================
 * IMPOUNDED PROPERTY AND VEHICLES (build 21c), reached from Orders & notices.
 *
 * What the council is holding for the resident (an article or vehicle it has
 * impounded and identified as theirs), claiming it, paying the release fee and
 * collecting it; and signing an unwanted vehicle over to the council. Only the
 * resident's own: nobody sees what the council holds for anyone else.
 * ===========================================================================*/
const day = (v?: string | null) => (v ? new Date(`${String(v).slice(0, 10)}T00:00:00`).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const money = (n: any) => `$${Number(n || 0).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const ISTATUS: Record<string, string> = { held: 'Held by the council', claimed: 'Claim with the council', awaiting_payment: 'Ready to collect', released: 'Collected', disposed: 'Disposed of', sold: 'Sold' };
const VSTATUS: Record<string, string> = { lodged: 'With the council', accepted: 'Collection booked', collected: 'Collected', declined: 'Not accepted', withdrawn: 'Withdrawn' };

export function ImpoundedScreen({ navigation }: AppScreenProps<'Impounded'>) {
  const styles = useStyles();
  const { isModuleOn } = useAuth();
  const [data, setData] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [claiming, setClaiming] = useState<any | null>(null);
  const [surrendering, setSurrendering] = useState(false);
  const [f, setF] = useState<Record<string, any>>({});
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => { try { setError(null); setData(await portal.myImpounded()); } catch (e: any) { setData({ items: [], surrenders: [] }); setError(e?.message || 'Could not load this.'); } }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const set = (k: string, v: any) => setF((p) => ({ ...p, [k]: v }));
  const claim = async () => {
    setBusy(true); setError(null);
    try { await portal.claimImpounded(claiming.id, f.detail || ''); setDone(`${claiming.impoundNumber}: your claim is with the council. You will be told the release fee and when to collect it.`); setClaiming(null); setF({}); load(); }
    catch (e: any) { setError(e?.message || 'The claim could not be sent.'); } finally { setBusy(false); }
  };
  const surrender = async () => {
    setBusy(true); setError(null);
    try { const r = await portal.surrenderVehicle({ registration: f.registration, makeModel: f.makeModel, vin: f.vin, location: f.location, isRegisteredOwner: !!f.owner, notes: f.notes }); setDone(`${r.surrenderNumber}: the council will contact you to arrange collection.`); setSurrendering(false); setF({}); load(); }
    catch (e: any) { setError(e?.message || 'It could not be sent.'); } finally { setBusy(false); }
  };
  const withdraw = async (v: any) => { setError(null); try { await portal.withdrawSurrender(v.id); setDone(`${v.surrenderNumber} withdrawn.`); load(); } catch (e: any) { setError(e?.message || 'It could not be withdrawn.'); } };

  if (claiming) {
    return (
      <Screen title="Claim it back" onBack={() => setClaiming(null)} footerNote={<Banner kind="error">{error}</Banner>}
        footer={<View style={styles.row}><Button title="Cancel" variant="ghost" onPress={() => setClaiming(null)} style={styles.fill} /><Button title="Claim" busy={busy} onPress={claim} style={styles.fill} /></View>}>
        <Lede>{claiming.description}{claiming.registration ? ` (${claiming.registration})` : ''}, impounded {day(claiming.impoundedOn)} from {claiming.foundLocation}.</Lede>
        <Field label="How you can show it is yours" multiline value={f.detail || ''} onChangeText={(v) => set('detail', v)} placeholder="For example, I will bring the registration papers" />
      </Screen>
    );
  }
  if (surrendering) {
    return (
      <Screen title="Surrender a vehicle" onBack={() => setSurrendering(false)} footerNote={<Banner kind="error">{error}</Banner>}
        footer={<View style={styles.row}><Button title="Cancel" variant="ghost" onPress={() => setSurrendering(false)} style={styles.fill} /><Button title="Send" busy={busy} onPress={surrender} style={styles.fill} /></View>}>
        <Lede>Sign an unwanted vehicle over to the council, which arranges collection. Only the registered owner can do this.</Lede>
        <Field label="Make and model" value={f.makeModel || ''} onChangeText={(v) => set('makeModel', v)} placeholder="For example, Toyota Corolla 2004" />
        <Field label="Registration number" value={f.registration || ''} onChangeText={(v) => set('registration', v)} />
        <Field label="VIN, if unregistered" value={f.vin || ''} onChangeText={(v) => set('vin', v)} />
        <Field label="Where the vehicle is" value={f.location || ''} onChangeText={(v) => set('location', v)} />
        <Field label="Anything the council should know (optional)" multiline value={f.notes || ''} onChangeText={(v) => set('notes', v)} placeholder="For example, keys in the letterbox, flat tyres" />
        <CheckRow label="I am the registered owner of this vehicle" value={!!f.owner} onChange={(v) => set('owner', v)} />
      </Screen>
    );
  }
  const items = data?.items || [], surrenders = data?.surrenders || [];
  return (
    <Screen title="Impounded property" refreshing={false} onRefresh={load}>
      <Banner kind="success">{done}</Banner>
      <Banner kind="error">{error}</Banner>
      {data === null ? <Loading label="Loading…" /> : (<>
        {!items.length && <EmptyState icon={<Ionicons name="cube-outline" size={40} color={colors.brandLight} />} title="The council is not holding anything of yours" body="If the council impounds something it knows is yours, it shows here and you can claim it back." />}
        {items.map((i: any) => (
          <Card key={i.id} style={styles.block}>
            <View style={styles.rowBetween}><Text style={styles.name}>{i.description}</Text><Text style={styles.status}>{ISTATUS[i.status] || i.status}</Text></View>
            <Text style={styles.body}>{i.registration ? `${i.registration}, ` : ''}impounded {day(i.impoundedOn)} from {i.foundLocation}</Text>
            <Text style={styles.muted}>{i.impoundNumber}{i.heldAt ? `, held at ${i.heldAt}` : ''}{i.disposeAfter && i.status === 'held' ? `, held until ${day(i.disposeAfter)}` : ''}</Text>
            {i.invoiceNumber && <Text style={styles.body}>Release fee {money(i.invoiceTotal)}, invoice {i.invoiceNumber}{i.paid ? ', paid: bring proof it is yours to collect it' : ''}</Text>}
            {i.canClaim && <Button title="Claim it back" onPress={() => { setDone(null); setF({}); setClaiming(i); }} />}
            {i.status === 'awaiting_payment' && i.invoiceNumber && !i.paid && isModuleOn('invoices') && <Button title="Pay in My invoices" variant="ghost" onPress={() => navigation.navigate('MyInvoices')} />}
          </Card>
        ))}
        <SectionTitle>Unwanted vehicles</SectionTitle>
        <Button title="Surrender a vehicle" variant="ghost" onPress={() => { setDone(null); setF({}); setSurrendering(true); }} />
        {surrenders.map((v: any) => (
          <Card key={v.id} style={styles.block}>
            <View style={styles.rowBetween}><Text style={styles.name}>{v.makeModel}</Text><Text style={styles.status}>{VSTATUS[v.status] || v.status}</Text></View>
            <Text style={styles.body}>{v.registration || v.vin}, {v.location}</Text>
            <Text style={styles.muted}>{v.surrenderNumber}{v.collectionOn ? `, collection ${day(v.collectionOn)}` : ''}</Text>
            {v.decisionNote && <Text style={styles.body}>{v.decisionNote}</Text>}
            {v.canWithdraw && <Button title="Withdraw" variant="ghost" onPress={() => withdraw(v)} />}
          </Card>
        ))}
      </>)}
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
  status: { color: colors.brand, fontWeight: '700', fontSize: fs(12.5) },
}));
