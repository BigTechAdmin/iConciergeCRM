import React, { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { colors, spacing, type, makeStyles, fs } from '../theme';
import { Banner, Button, Card, EmptyState, Field, Lede, Loading, SectionTitle } from '../components/ui';
import { CheckRow, Select } from '../components/inputs';
import { Screen } from '../components/Screen';
import { Ionicons } from '../components/icons';
import { portal } from '../api/portal';
import type { AppScreenProps } from '../navigation/types';

/* =============================================================================
 * ASSISTED BIN SERVICE (build 21d), reached from Waste Bookings.
 *
 * A household that cannot take its bins to the kerb asks for the crew to
 * collect them from the property and return them. The council approves it for
 * a period and reviews it. Only the resident's own requests and properties.
 * ===========================================================================*/
const day = (v?: string | null) => (v ? new Date(`${String(v).slice(0, 10)}T00:00:00`).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const STATUS: Record<string, string> = { lodged: 'With the council', approved: 'Approved', declined: 'Not approved', ended: 'Ended', withdrawn: 'Withdrawn' };

export function AssistedBinsScreen(_props: AppScreenProps<'AssistedBins'>) {
  const styles = useStyles();
  const [data, setData] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [f, setF] = useState<Record<string, any>>({});
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => { try { setError(null); setData(await portal.myAssistedBins()); } catch (e: any) { setData({ services: [], properties: [] }); setError(e?.message || 'Could not load this.'); } }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const set = (k: string, v: any) => setF((p) => ({ ...p, [k]: v }));
  const send = async () => {
    setBusy(true); setError(null);
    try { const r = await portal.askAssistedBins({ propertyId: f.propertyId, reason: f.reason, noOneElse: !!f.noOneElse, binLocation: f.binLocation }); setDone(`${r.requestNumber}: your request is with the council.`); setAsking(false); setF({}); load(); }
    catch (e: any) { setError(e?.message || 'It could not be sent.'); } finally { setBusy(false); }
  };
  const withdraw = async (s: any) => { setError(null); try { await portal.withdrawAssistedBins(s.id); setDone(`${s.requestNumber} withdrawn.`); load(); } catch (e: any) { setError(e?.message || 'It could not be withdrawn.'); } };

  if (asking) {
    return (
      <Screen title="Ask for help" onBack={() => setAsking(false)} footerNote={<Banner kind="error">{error}</Banner>}
        footer={<View style={styles.row}><Button title="Cancel" variant="ghost" onPress={() => setAsking(false)} style={styles.fill} /><Button title="Send" busy={busy} onPress={send} style={styles.fill} /></View>}>
        <Lede>The crew collects your bins from the property and puts them back. The council approves it for a period and reviews it.</Lede>
        <Select label="Property" value={f.propertyId || null} options={(data?.properties || []).map((p: any) => ({ value: p.id, label: p.address }))} onChange={(v) => set('propertyId', v)} placeholder="Choose the property" />
        <Field label="Why the bins cannot go to the kerb" multiline value={f.reason || ''} onChangeText={(v) => set('reason', v)} />
        <Field label="Where the bins are kept" value={f.binLocation || ''} onChangeText={(v) => set('binLocation', v)} placeholder="For example, beside the side gate" />
        <CheckRow label="No one at the property can take the bins out" value={!!f.noOneElse} onChange={(v) => set('noOneElse', v)} />
      </Screen>
    );
  }
  const services = data?.services || [];
  return (
    <Screen title="Assisted bins" refreshing={false} onRefresh={load}>
      <Banner kind="success">{done}</Banner>
      <Banner kind="error">{error}</Banner>
      {data === null ? <Loading label="Loading…" /> : (<>
        <Lede>If nobody at home can take the bins to the kerb, the crew can collect them from the property.</Lede>
        {data.properties.length ? <Button title="Ask for an assisted service" onPress={() => { setDone(null); setF({}); setAsking(true); }} /> : <Lede>Add your property to your account first, from My Properties.</Lede>}
        <SectionTitle>My requests</SectionTitle>
        {!services.length && <EmptyState icon={<Ionicons name="trash-outline" size={40} color={colors.brandLight} />} title="No requests" body="An assisted service you ask for shows here." />}
        {services.map((s: any) => (
          <Card key={s.id} style={styles.block}>
            <View style={styles.rowBetween}><Text style={styles.name}>{s.address}</Text><Text style={styles.status}>{STATUS[s.status] || s.status}</Text></View>
            <Text style={styles.muted}>{s.requestNumber}{s.startsOn ? `, from ${day(s.startsOn)}` : ''}{s.reviewOn ? `, review by ${day(s.reviewOn)}` : ''}</Text>
            {s.decisionNote && <Text style={styles.body}>{s.decisionNote}</Text>}
            {s.canWithdraw && <Button title={s.status === 'approved' ? 'Stop the service' : 'Withdraw'} variant="ghost" onPress={() => withdraw(s)} />}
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
