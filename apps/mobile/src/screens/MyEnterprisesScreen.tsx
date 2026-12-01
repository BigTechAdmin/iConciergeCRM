import React, { useCallback, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, spacing, type, makeStyles, fs } from '../theme';
import { Banner, Button, Card, EmptyState, Field, Lede, Loading, SectionTitle } from '../components/ui';
import { DateField } from '../components/Calendar';
import { Screen } from '../components/Screen';
import { Ionicons } from '../components/icons';
import { portal } from '../api/portal';
import type { AppScreenProps } from '../navigation/types';

/* =============================================================================
 * TIMBER AND TRADE ACCOUNTS (build 20a).
 *
 * Ordering treated timber for collection from the council's plant (the
 * catalogue shows whether an item is in stock, never how many), the resident's
 * own orders, and their trade accounts at the bonded liquor store or the
 * timber plant: what is waiting for the next statement and past statements.
 * A business with a current liquor licence can apply for a bonded store
 * account here.
 * ===========================================================================*/
const day = (v?: string | null) => (v ? new Date(`${String(v).slice(0, 10)}T00:00:00`).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const money = (n: any) => `$${Number(n || 0).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const OSTATUS: Record<string, string> = { placed: 'With the council', ready: 'Ready to collect', collected: 'Collected', cancelled: 'Cancelled' };
const ASTATUS: Record<string, string> = { pending: 'Waiting for the council', open: 'Open', suspended: 'Suspended', closed: 'Closed', refused: 'Refused' };

export function MyEnterprisesScreen(_props: AppScreenProps<'MyEnterprises'>) {
  const styles = useStyles();
  const [data, setData] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [mode, setMode] = useState<'' | 'order' | 'account'>('');
  const [cat, setCat] = useState<any | null>(null);
  const [qty, setQty] = useState<Record<string, string>>({});
  const [wanted, setWanted] = useState<string | null>(null); const [note, setNote] = useState('');
  const [biz, setBiz] = useState(''); const [lic, setLic] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => { try { setError(null); setData(await portal.myEnterprises()); } catch (e: any) { setData({ accounts: [], orders: [], licences: [] }); setError(e?.message || 'Could not load your orders and accounts.'); } }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const back = () => { setMode(''); setError(null); };
  const startOrder = async () => {
    setDone(null); setError(null); setQty({}); setWanted(null); setNote(''); setCat(null); setMode('order');
    try { setCat(await portal.enterpriseCatalogue('timber_plant')); } catch (e: any) { setError(e?.message || 'Could not load what the plant sells.'); }
  };
  const lines = Object.entries(qty).filter(([, q]) => Number(q) > 0).map(([stockItemId, q]) => ({ stockItemId, quantity: Number(q) }));
  const estimate = lines.reduce((t, l) => t + l.quantity * Number(cat?.items.find((i: any) => i.stockItemId === l.stockItemId)?.unitPrice || 0), 0);
  const order = async () => {
    setBusy(true); setError(null);
    try { const r = await portal.placeEnterpriseOrder({ outletCode: 'timber_plant', lines, wantedBy: wanted || undefined, note: note || undefined }); setDone(`Order ${r.orderNumber} is placed (about ${money(r.estimate)}). You will see here when it is ready to collect, and it is charged when you collect it.`); setMode(''); load(); }
    catch (e: any) { setError(e?.message || 'The order could not be placed.'); } finally { setBusy(false); }
  };
  const apply = async () => {
    setBusy(true); setError(null);
    try { const r = await portal.applyTradeAccount({ outletCode: 'bonded_store', businessName: biz || undefined, liqLicenceId: lic }); setDone(`Your application ${r.accountNumber} is with the council.`); setMode(''); load(); }
    catch (e: any) { setError(e?.message || 'The application could not be made.'); } finally { setBusy(false); }
  };
  const cancel = async (o: any) => {
    setError(null); setDone(null);
    try { await portal.cancelEnterpriseOrder(o.id); setDone(`Order ${o.orderNumber} is cancelled.`); load(); } catch (e: any) { setError(e?.message || 'The order could not be cancelled.'); }
  };

  if (mode === 'order') {
    return (
      <Screen title="Order treated timber" onBack={back} footerNote={<Banner kind="error">{error}</Banner>}
        footer={<View style={styles.row}><Button title="Cancel" variant="ghost" onPress={back} style={styles.fill} /><Button title="Place order" busy={busy} disabled={!lines.length} onPress={order} style={styles.fill} /></View>}>
        <Lede>Choose what you need. The council makes up the order and lets you know when it is ready; it is charged at collection.</Lede>
        {!cat ? (error ? <Text style={styles.bad}>{error}</Text> : <Loading label="Loading…" />) : cat.items.length === 0 ? <Text style={styles.muted}>The plant has nothing listed for sale just now.</Text> : cat.items.map((i: any) => (
          <Card key={i.stockItemId} style={styles.block}>
            <View style={styles.rowBetween}><Text style={styles.name}>{i.name}</Text><Text style={styles.price}>{money(i.unitPrice)} {String(i.unit).toUpperCase() === 'EACH' ? 'each' : `per ${String(i.unit).toLowerCase()}`}</Text></View>
            <Text style={i.inStock ? styles.ok : styles.bad}>{i.inStock ? 'In stock' : 'Out of stock just now'}</Text>
            <Field label="How many" keyboardType="numeric" value={qty[i.stockItemId] || ''} onChangeText={(v) => setQty((q) => ({ ...q, [i.stockItemId]: v }))} />
          </Card>))}
        {lines.length > 0 && <Text style={styles.price}>About {money(estimate)} with GST</Text>}
        <DateField label="Wanted by" value={wanted} onChange={setWanted} placeholder="DD/MM/YYYY" />
        <Field label="Anything the plant should know" multiline value={note} onChangeText={setNote} />
      </Screen>
    );
  }
  if (mode === 'account') {
    const lics = data?.licences || [];
    return (
      <Screen title="Trade account" onBack={back} footerNote={<Banner kind="error">{error}</Banner>}
        footer={<View style={styles.row}><Button title="Cancel" variant="ghost" onPress={back} style={styles.fill} /><Button title="Apply" busy={busy} disabled={!lic} onPress={apply} style={styles.fill} /></View>}>
        <Lede>A trade account at the bonded liquor store is for a business with a current liquor licence. Purchases go on a monthly statement.</Lede>
        <Text style={styles.label}>Your liquor licence</Text>
        <View style={styles.chips}>{lics.map((l: any) => (
          <Pressable key={l.id} accessibilityRole="button" accessibilityState={{ selected: lic === l.id }} aria-selected={lic === l.id} onPress={() => setLic(l.id)} style={[styles.chip, lic === l.id && styles.chipOn]}>
            <Text style={[styles.chipText, lic === l.id && styles.onBrand]}>{l.licenceNumber}, {l.premises}</Text></Pressable>))}</View>
        <Field label="Business name (if different from yours)" value={biz} onChangeText={setBiz} />
      </Screen>
    );
  }
  const accounts = data?.accounts || [], orders = data?.orders || [], licences = data?.licences || [];
  const hasBonded = accounts.some((a: any) => a.outletCode === 'bonded_store' && ['pending', 'open', 'suspended'].includes(a.status));
  return (
    <Screen title="Timber and trade" refreshing={false} onRefresh={load}>
      <Banner kind="success">{done}</Banner>
      <Banner kind="error">{error}</Banner>
      <Button title="Order treated timber" onPress={startOrder} />
      {licences.length > 0 && !hasBonded && <Button title="Apply for a bonded store trade account" variant="ghost" onPress={() => { setDone(null); setError(null); setLic(licences.length === 1 ? licences[0].id : ''); setBiz(''); setMode('account'); }} />}
      {data === null ? <Loading label="Loading…" /> : !accounts.length && !orders.length ? (
        <EmptyState icon={<Ionicons name="cube-outline" size={40} color={colors.brandLight} />} title="No orders or trade accounts yet" body="You can order treated timber here for collection from the council’s plant." />
      ) : null}
      {!!orders.length && <SectionTitle>My orders</SectionTitle>}
      {orders.map((o: any) => (<Card key={o.id} style={styles.block}>
        <View style={styles.rowBetween}><Text style={styles.name}>Order {o.orderNumber}</Text><Text style={[styles.status, o.status === 'cancelled' && styles.badText]}>{OSTATUS[o.status] || o.status}</Text></View>
        {o.lines.map((l: any, i: number) => <Text key={i} style={styles.body}>{l.quantity} x {l.name}</Text>)}
        <Text style={styles.muted}>About {money(o.estimate)}{o.wantedBy ? `, wanted by ${day(o.wantedBy)}` : ''}</Text>
        {!!o.statusNote && <Text style={styles.body}>{o.statusNote}</Text>}
        {o.status === 'placed' && <Button title="Cancel this order" variant="ghost" onPress={() => cancel(o)} />}
      </Card>))}
      {!!accounts.length && <SectionTitle>Trade accounts</SectionTitle>}
      {accounts.map((a: any) => (<Card key={a.id} style={styles.block}>
        <View style={styles.rowBetween}><Text style={styles.name}>{a.outlet} {a.accountNumber}</Text><Text style={[styles.status, ['refused', 'suspended', 'closed'].includes(a.status) && styles.badText]}>{ASTATUS[a.status] || a.status}</Text></View>
        <Text style={styles.body}>{a.businessName}{a.licenceNumber ? `, licence ${a.licenceNumber}` : ''}</Text>
        {!!a.statusNote && <Text style={styles.body}>Reason: {a.statusNote}</Text>}
        {a.status === 'open' && <Text style={styles.body}>On your next statement: {money(a.unbilled)}{a.creditLimit != null ? ` (limit ${money(a.creditLimit)})` : ''}</Text>}
        {a.sales.map((s: any, i: number) => <Text key={i} style={styles.muted}>{day(s.saleDate)} {s.saleNumber}: {money(s.total)}{s.statementMonth ? `, statement ${s.statementMonth}` : ''}</Text>)}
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
  ok: { ...type.small, color: colors.success, marginTop: 4 },
  bad: { ...type.small, color: colors.danger, marginTop: 4 },
  badText: { color: colors.danger },
  status: { color: colors.brand, fontWeight: '700', fontSize: fs(12.5) },
  price: { color: colors.brand, fontWeight: '700', fontSize: fs(13.5) },
  label: { ...type.small, color: colors.textDim, marginTop: spacing(3), fontWeight: '600' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: spacing(2) },
  chip: { borderWidth: 1, borderColor: colors.brand, borderRadius: radius.sm, paddingHorizontal: 14, paddingVertical: 8 },
  chipOn: { backgroundColor: colors.brand },
  chipText: { color: colors.brand, fontWeight: '600' },
  onBrand: { color: colors.onBrand },
}));
