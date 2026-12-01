import React, { useCallback, useState } from 'react';
import { View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { colors } from '../theme';
import { Banner, Button, EmptyState, Field, Lede, Loading, SectionTitle } from '../components/ui';
import { CheckRow, Select } from '../components/inputs';
import { Screen } from '../components/Screen';
import { Ionicons } from '../components/icons';
import { portal } from '../api/portal';
import type { AppScreenProps } from '../navigation/types';
import { RequestCard, day, useFormStyles } from './FormsKit';

/* =============================================================================
 * NATURE STRIP MOWING HELP (build 24), reached from My Properties.
 *
 * A household that owns and lives at the property and cannot keep the nature
 * strip mown asks the council to mow it for the financial year. Only the
 * resident's own properties and requests.
 * ===========================================================================*/
const STATUS: Record<string, string> = { lodged: 'With the council', approved: 'Approved', declined: 'Not approved', ended: 'Ended', withdrawn: 'Withdrawn' };

export function NatureStripScreen(_props: AppScreenProps<'NatureStrip'>) {
  const styles = useFormStyles();
  const [data, setData] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [f, setF] = useState<Record<string, any>>({});
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => { try { setError(null); setData(await portal.myNatureStrip()); } catch (e: any) { setData({ offered: false, properties: [], requests: [] }); setError(e?.message || 'Could not load this.'); } }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const set = (k: string, v: any) => setF((p) => ({ ...p, [k]: v }));
  const send = async () => {
    setBusy(true); setError(null);
    try { const r = await portal.askNatureStrip({ propertyId: f.propertyId, reason: f.reason, livesThere: !!f.livesThere }); setDone(`${r.requestNumber}: your request is with the council. Have your evidence ready if the council asks for it.`); setAsking(false); setF({}); load(); }
    catch (e: any) { setError(e?.message || 'It could not be sent.'); } finally { setBusy(false); }
  };
  const withdraw = async (n: any) => { setError(null); try { await portal.withdrawNatureStrip(n.id); setDone(`${n.requestNumber} withdrawn.`); load(); } catch (e: any) { setError(e?.message || 'It could not be withdrawn.'); } };

  if (asking) {
    return (
      <Screen title="Ask for mowing help" onBack={() => setAsking(false)} footerNote={<Banner kind="error">{error}</Banner>}
        footer={<View style={styles.row}><Button title="Cancel" variant="ghost" onPress={() => setAsking(false)} style={styles.fill} /><Button title="Send" busy={busy} onPress={send} style={styles.fill} /></View>}>
        <Lede>Help runs until 30 June. The council may ask for evidence, such as a medical certificate.</Lede>
        <Select label="Property" value={f.propertyId || null} options={data.properties.map((p: any) => ({ value: p.id, label: p.address }))} onChange={(v) => set('propertyId', v)} placeholder="Choose the property" />
        <Field label="Why the household cannot mow the nature strip" multiline value={f.reason || ''} onChangeText={(v) => set('reason', v)} />
        <CheckRow label="I own the property and live there" value={!!f.livesThere} onChange={(v) => set('livesThere', v)} />
      </Screen>
    );
  }
  const reqs = data?.requests || [];
  return (
    <Screen title="Nature strip help" refreshing={false} onRefresh={load}>
      <Banner kind="success">{done}</Banner>
      <Banner kind="error">{error}</Banner>
      {data === null ? <Loading label="Loading…" /> : (<>
        <Lede>If nobody in the household can mow the nature strip because of age, illness or disability, the council can mow it for the year.</Lede>
        {!data.offered ? <Lede>The council does not take these requests in the app. Contact the council to ask.</Lede>
          : data.properties.length ? <Button title="Ask for mowing help" onPress={() => { setDone(null); setF({}); setAsking(true); }} /> : <Lede>Add your property to your account first.</Lede>}
        <SectionTitle>My requests</SectionTitle>
        {!reqs.length && <EmptyState icon={<Ionicons name="leaf-outline" size={40} color={colors.brandLight} />} title="No requests" body="A request you make shows here." />}
        {reqs.map((n: any) => (
          <RequestCard key={n.id} title={n.address} status={STATUS[n.status] || n.status}
            lines={[`${n.requestNumber}, until ${day(n.yearEndsOn)}${n.status === 'approved' && n.nextMow ? `, next mow about ${day(n.nextMow)}` : ''}`, n.decisionNote]}
            onWithdraw={n.canWithdraw ? () => withdraw(n) : undefined} withdrawLabel={n.status === 'approved' ? 'Stop the help' : 'Withdraw'} />
        ))}
      </>)}
    </Screen>
  );
}
