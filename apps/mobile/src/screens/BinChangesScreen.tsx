import React, { useCallback, useState } from 'react';
import { View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { colors } from '../theme';
import { Banner, Button, EmptyState, Field, Lede, Loading, SectionTitle } from '../components/ui';
import { Select } from '../components/inputs';
import { Screen } from '../components/Screen';
import { Ionicons } from '../components/icons';
import { portal } from '../api/portal';
import { money } from '../util/format';
import type { AppScreenProps } from '../navigation/types';
import { RequestCard, day, useFormStyles } from './FormsKit';

/* =============================================================================
 * BINS FOR MY PROPERTY (build 24), reached from Waste Bookings.
 *
 * An extra bin, a larger or smaller bin, or an extra bin given back, at the
 * council's charges. Only the resident's own properties and requests.
 * ===========================================================================*/
const KINDS = [
  { value: 'additional', label: 'An extra bin' },
  { value: 'larger', label: 'A larger bin' },
  { value: 'smaller', label: 'A smaller bin' },
  { value: 'return_additional', label: 'Give back an extra bin' },
];
const STATUS: Record<string, string> = { lodged: 'With the council', approved: 'Approved', delivered: 'Done', declined: 'Not approved', withdrawn: 'Withdrawn' };

export function BinChangesScreen(_props: AppScreenProps<'BinChanges'>) {
  const styles = useFormStyles();
  const [data, setData] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [f, setF] = useState<Record<string, any>>({});
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => { try { setError(null); setData(await portal.myBinRequests()); } catch (e: any) { setData({ properties: [], binTypes: [], bins: [], requests: [], charges: {} }); setError(e?.message || 'Could not load this.'); } }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const set = (k: string, v: any) => setF((p) => ({ ...p, [k]: v }));
  const send = async () => {
    setBusy(true); setError(null);
    try { const r = await portal.askBinRequest({ propertyId: f.propertyId, kind: f.kind, binTypeId: f.binTypeId, sizeLitres: f.sizeLitres, quantity: f.quantity || 1, reason: f.reason }); setDone(`${r.requestNumber}: your request is with the council.`); setAsking(false); setF({}); load(); }
    catch (e: any) { setError(e?.message || 'It could not be sent.'); } finally { setBusy(false); }
  };
  const withdraw = async (r: any) => { setError(null); try { await portal.withdrawBinRequest(r.id); setDone(`${r.requestNumber} withdrawn.`); load(); } catch (e: any) { setError(e?.message || 'It could not be withdrawn.'); } };
  const ch = data?.charges || {};

  if (asking) {
    return (
      <Screen title="Ask about bins" onBack={() => setAsking(false)} footerNote={<Banner kind="error">{error}</Banner>}
        footer={<View style={styles.row}><Button title="Cancel" variant="ghost" onPress={() => setAsking(false)} style={styles.fill} /><Button title="Send" busy={busy} onPress={send} style={styles.fill} /></View>}>
        <Select label="Property" value={f.propertyId || null} options={data.properties.map((p: any) => ({ value: p.id, label: p.address }))} onChange={(v) => set('propertyId', v)} placeholder="Choose the property" />
        <Select label="What you need" value={f.kind || null} options={KINDS} onChange={(v) => set('kind', v)} placeholder="Choose" />
        <Select label="Which bin" value={f.binTypeId || null} options={data.binTypes.map((b: any) => ({ value: b.id, label: `${b.name} (${b.lidColour} lid)` }))} onChange={(v) => set('binTypeId', v)} placeholder="Choose the bin" />
        {['larger', 'smaller'].includes(f.kind) && <Field label="Size you need, in litres" value={f.sizeLitres ? String(f.sizeLitres) : ''} onChangeText={(v) => set('sizeLitres', v.replace(/\D/g, ''))} keyboardType="number-pad" placeholder="For example 240" />}
        {['additional', 'return_additional'].includes(f.kind) && <Field label="How many" value={f.quantity ? String(f.quantity) : '1'} onChangeText={(v) => set('quantity', Number(v.replace(/\D/g, '')) || '')} keyboardType="number-pad" />}
        <Field label="Why (optional)" multiline value={f.reason || ''} onChangeText={(v) => set('reason', v)} />
        {f.kind === 'additional' && ch.extraBinAnnual != null && <Lede>{`An extra bin costs ${money(ch.extraBinAnnual)} a year, added to your rates.`}</Lede>}
        {f.kind && f.kind !== 'return_additional' && ch.deliveryFee != null && ch.deliveryFee > 0 && <Lede>{`Delivery is ${money(ch.deliveryFee)} a bin, invoiced once it is approved.`}</Lede>}
      </Screen>
    );
  }
  const reqs = data?.requests || [];
  return (
    <Screen title="My bins" refreshing={false} onRefresh={load}>
      <Banner kind="success">{done}</Banner>
      <Banner kind="error">{error}</Banner>
      {data === null ? <Loading label="Loading…" /> : (<>
        <Lede>Ask for an extra bin, a larger or smaller one, or give an extra bin back. A broken or stolen bin is reported as a service request.</Lede>
        {(data.bins || []).filter((b: any) => b.extraQuantity > 0 || b.sizeLitres).map((b: any, i: number) => {
          const p = data.properties.find((x: any) => x.id === b.propertyId);
          return <Lede key={i}>{`${p?.address || ''}: ${b.binType}${b.sizeLitres ? `, ${b.sizeLitres} litres` : ''}${b.extraQuantity ? `, ${b.extraQuantity} extra` : ''}`}</Lede>;
        })}
        {data.properties.length ? <Button title="Ask about bins" onPress={() => { setDone(null); setF({ quantity: 1 }); setAsking(true); }} /> : <Lede>Add your property to your account first, from My Properties.</Lede>}
        <SectionTitle>My requests</SectionTitle>
        {!reqs.length && <EmptyState icon={<Ionicons name="trash-outline" size={40} color={colors.brandLight} />} title="No requests" body="A request you make shows here." />}
        {reqs.map((r: any) => (
          <RequestCard key={r.id} title={`${r.kindLabel}: ${r.binType}`} status={STATUS[r.status] || r.status}
            lines={[`${r.requestNumber}, ${r.address}${r.deliveredOn ? `, done ${day(r.deliveredOn)}` : ''}`, r.decisionNote]} onWithdraw={r.canWithdraw ? () => withdraw(r) : undefined} />
        ))}
      </>)}
    </Screen>
  );
}
