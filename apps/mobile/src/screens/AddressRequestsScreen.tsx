import React, { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { colors, spacing, type, makeStyles, fs } from '../theme';
import { Banner, Button, Card, EmptyState, Field, Lede, Loading, SectionTitle } from '../components/ui';
import { Select } from '../components/inputs';
import { Screen } from '../components/Screen';
import { Ionicons } from '../components/icons';
import { portal } from '../api/portal';
import type { AppScreenProps } from '../navigation/types';

/* =============================================================================
 * STREET NUMBERING (build 21b), reached from My Properties.
 *
 * Asking for numbers for new dwellings once a development is approved, or a
 * change of number or address, for a property on the resident's own account.
 * An officer allocates them and the resident is told. Only their own requests.
 * ===========================================================================*/
const money = (n: any) => `$${Number(n || 0).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const KIND = [{ value: 'new_dwellings', label: 'Numbers for new dwellings' }, { value: 'change_number', label: 'Change of street number' }, { value: 'change_address', label: 'Change of address' }];
const STATUS: Record<string, string> = { lodged: 'With the council', allocated: 'Allocated', refused: 'Not allocated', withdrawn: 'Withdrawn' };

export function AddressRequestsScreen(_props: AppScreenProps<'AddressRequests'>) {
  const styles = useStyles();
  const [data, setData] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [f, setF] = useState<Record<string, string | null>>({});
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => { try { setError(null); setData(await portal.myNumberingRequests()); } catch (e: any) { setData({ properties: [], requests: [], open: false }); setError(e?.message || 'Could not load your requests.'); } }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const set = (k: string, v: string | null) => setF((p) => ({ ...p, [k]: v }));
  const send = async () => {
    setBusy(true); setError(null);
    try {
      const r = await portal.askForNumbering({ kind: f.kind, propertyId: f.propertyId, consentNumber: f.consentNumber || undefined, dwellings: f.dwellings ? Number(f.dwellings) : undefined, proposed: f.proposed || undefined, reason: f.reason });
      setDone(`${r.requestNumber} is with the council.${r.invoiceNumber ? ` Pay invoice ${r.invoiceNumber} in My invoices.` : ''} You will be told the numbers once they are allocated.`);
      setAsking(false); setF({}); load();
    } catch (e: any) { setError(e?.message || 'The request could not be sent.'); } finally { setBusy(false); }
  };
  const withdraw = async (r: any) => { setError(null); try { await portal.withdrawNumbering(r.id); setDone(`${r.requestNumber} withdrawn.`); load(); } catch (e: any) { setError(e?.message || 'It could not be withdrawn.'); } };

  if (asking) {
    return (
      <Screen title="Ask for numbering" onBack={() => setAsking(false)} footerNote={<Banner kind="error">{error}</Banner>}
        footer={<View style={styles.row}><Button title="Cancel" variant="ghost" onPress={() => setAsking(false)} style={styles.fill} /><Button title="Send request" busy={busy} onPress={send} style={styles.fill} /></View>}>
        <Lede>{data?.fee ? `The fee is ${money(data.fee)}, invoiced when you send this.` : 'The council allocates street numbers and addresses.'}</Lede>
        <Select label="What you need" value={f.kind || null} options={KIND} onChange={(v) => set('kind', v)} placeholder="Choose one" />
        <Select label="Property" value={f.propertyId || null} options={(data?.properties || []).map((p: any) => ({ value: p.id, label: p.address }))} onChange={(v) => set('propertyId', v)} placeholder="Choose the property" />
        {f.kind === 'new_dwellings' && <>
          <Field label="Development consent or CDC number" value={f.consentNumber || ''} onChangeText={(v) => set('consentNumber', v)} placeholder="For example, DA2026/0123" />
          <Field label="How many dwellings need a number" keyboardType="number-pad" value={f.dwellings || ''} onChangeText={(v) => set('dwellings', v.replace(/\D/g, ''))} />
        </>}
        <Field label="Numbers or address you would like (optional)" value={f.proposed || ''} onChangeText={(v) => set('proposed', v)} />
        <Field label="What is needed and why" multiline value={f.reason || ''} onChangeText={(v) => set('reason', v)} placeholder="For example, two new townhouses at the rear of the lot" />
      </Screen>
    );
  }
  const requests = data?.requests || [];
  return (
    <Screen title="Street numbering" refreshing={false} onRefresh={load}>
      <Banner kind="success">{done}</Banner>
      <Banner kind="error">{error}</Banner>
      {data === null ? <Loading label="Loading…" /> : (<>
        {!data.open ? <Lede>The council does not take street numbering requests in the app yet.</Lede>
          : !data.properties.length ? <Lede>Add your property to your account first, from My Properties.</Lede>
            : <Button title="Ask for street numbering" onPress={() => { setDone(null); setAsking(true); }} />}
        <SectionTitle>My requests</SectionTitle>
        {!requests.length && <EmptyState icon={<Ionicons name="home-outline" size={40} color={colors.brandLight} />} title="No requests yet" body="Requests for street numbers and address changes show here." />}
        {requests.map((r: any) => (
          <Card key={r.id} style={styles.block}>
            <View style={styles.rowBetween}><Text style={styles.name}>{(KIND.find((k) => k.value === r.kind) || { label: r.kind }).label}</Text><Text style={styles.status}>{STATUS[r.status] || r.status}</Text></View>
            <Text style={styles.body}>{r.address}</Text>
            <Text style={styles.muted}>{r.requestNumber}{r.invoiceNumber ? `, invoice ${r.invoiceNumber}` : ''}</Text>
            {r.allocated && <Text style={styles.body}>Allocated: {r.allocated}</Text>}
            {r.decisionNote && <Text style={styles.body}>{r.decisionNote}</Text>}
            {r.canWithdraw && <Button title="Withdraw this request" variant="ghost" onPress={() => withdraw(r)} />}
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
