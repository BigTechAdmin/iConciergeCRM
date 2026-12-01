import React, { useCallback, useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { colors, spacing, type, makeStyles, fs } from '../theme';
import { Banner, Button, Card, Field } from '../components/ui';
import { Select } from '../components/inputs';
import { DateField } from '../components/Calendar';
import { portal } from '../api/portal';
import { shortDate } from '../util/format';

/* =============================================================================
 * TELLING THE COUNCIL ABOUT A CHANGE (build 21d), on the animal's own screen:
 * a new owner, a new address, a microchip, and renewing an annual permit. A
 * move to another of the owner's properties is done at once; a new owner who
 * has the app accepts it there; a microchip is verified by an officer.
 * ===========================================================================*/
const STATUS: Record<string, string> = { lodged: 'With the council', awaiting_new_owner: 'Waiting for the new owner', completed: 'Done', declined: 'Not made', withdrawn: 'Withdrawn' };
const KIND: Record<string, string> = { change_owner: 'New owner', change_address: 'New address', microchip: 'Microchip' };

export function AnimalChangesPanel({ animalId, onChanged }: { animalId: string; onChanged?: () => void }) {
  const styles = useStyles();
  const [data, setData] = useState<any | null>(null);
  const [renewal, setRenewal] = useState<any | null>(null);
  const [mode, setMode] = useState<string | null>(null);
  const [f, setF] = useState<Record<string, any>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const load = useCallback(async () => {
    try { setData(await portal.myAnimalRequests()); } catch { setData({ mine: [], incoming: [], properties: [] }); }
    try { setRenewal(await portal.myPermitRenewal(animalId)); } catch { setRenewal(null); }
  }, [animalId]);
  useEffect(() => { load(); }, [load]);
  const set = (k: string, v: any) => setF((p) => ({ ...p, [k]: v }));
  const send = async () => {
    setBusy(true); setError(null);
    try {
      const r = await portal.askAnimalChange(animalId, { kind: mode, ...f });
      setDone(r.status === 'completed' ? 'Done: the new address is recorded.' : r.status === 'awaiting_new_owner' ? `${r.requestNumber}: the new owner has been asked to accept it in the app.` : `${r.requestNumber} is with the council.`);
      setMode(null); setF({}); load(); onChanged?.();
    } catch (e: any) { setError(e?.message || 'It could not be sent.'); } finally { setBusy(false); }
  };
  const renew = async () => {
    setBusy(true); setError(null);
    try { const r = await portal.renewMyPermit(animalId); setDone(r.payNow ? `Renewed to ${shortDate(r.expiresOn)}. Pay the fee below to finish.` : `Renewed to ${shortDate(r.expiresOn)}.`); load(); onChanged?.(); }
    catch (e: any) { setError(e?.message || 'It could not be renewed.'); } finally { setBusy(false); }
  };
  const withdraw = async (q: any) => { setError(null); try { await portal.withdrawAnimalChange(q.id); setDone(`${q.requestNumber} withdrawn.`); load(); } catch (e: any) { setError(e?.message || 'It could not be withdrawn.'); } };
  const mine = (data?.mine || []).filter((q: any) => q.animalId === animalId);

  return (
    <Card style={styles.block}>
      <Text style={styles.name}>Tell the council about a change</Text>
      <Banner kind="success">{done}</Banner>
      <Banner kind="error">{error}</Banner>
      {!mode && <View style={styles.row}>
        <Button title="New owner" variant="ghost" onPress={() => { setDone(null); setF({}); setMode('change_owner'); }} style={styles.fill} />
        <Button title="New address" variant="ghost" onPress={() => { setDone(null); setF({}); setMode('change_address'); }} style={styles.fill} />
        <Button title="Microchip" variant="ghost" onPress={() => { setDone(null); setF({}); setMode('microchip'); }} style={styles.fill} />
      </View>}
      {mode === 'change_owner' && <>
        <Text style={styles.body}>Give the new owner’s email. If they use the app, they accept it there; otherwise the council completes it.</Text>
        <Field label="New owner’s email" keyboardType="email-address" autoCapitalize="none" value={f.newOwnerEmail || ''} onChangeText={(v) => set('newOwnerEmail', v)} />
      </>}
      {mode === 'change_address' && <>
        <Select label="Another of your properties" value={f.newPropertyId || null} options={(data?.properties || []).map((p: any) => ({ value: p.id, label: p.address }))} onChange={(v) => set('newPropertyId', v)} placeholder="Choose, or enter an address below" />
        {!f.newPropertyId && <Field label="Or the new address" value={f.newAddress || ''} onChangeText={(v) => set('newAddress', v)} />}
      </>}
      {mode === 'microchip' && <>
        <Field label="Microchip number (15 digits)" keyboardType="number-pad" value={f.microchipNumber || ''} onChangeText={(v) => set('microchipNumber', v.replace(/\D/g, ''))} />
        <Field label="Implanted by (vet or authorised identifier)" value={f.microchipImplanter || ''} onChangeText={(v) => set('microchipImplanter', v)} />
        <DateField label="Date implanted" value={f.microchipImplantedOn || null} onChange={(v) => set('microchipImplantedOn', v)} placeholder="DD/MM/YYYY" allowPast />
      </>}
      {mode && <View style={styles.row}><Button title="Cancel" variant="ghost" onPress={() => setMode(null)} style={styles.fill} /><Button title="Send" busy={busy} onPress={send} style={styles.fill} /></View>}
      {renewal?.hasPermit && (renewal.canRenew
        ? <Button title={`Renew the annual permit (expires ${shortDate(renewal.expiresOn)})`} busy={busy} onPress={renew} />
        : <Text style={styles.muted}>Annual permit: {renewal.reason}</Text>)}
      {mine.map((q: any) => (
        <View key={q.id} style={styles.item}>
          <View style={styles.rowBetween}><Text style={styles.body}>{KIND[q.kind]}: {q.kind === 'change_owner' ? q.newOwnerEmail : q.kind === 'change_address' ? (q.newPropertyAddress || q.newAddress) : q.microchipNumber}</Text><Text style={styles.status}>{STATUS[q.status] || q.status}</Text></View>
          {q.decisionNote && <Text style={styles.muted}>{q.decisionNote}</Text>}
          {q.canWithdraw && <Button title="Withdraw" variant="ghost" onPress={() => withdraw(q)} />}
        </View>
      ))}
    </Card>
  );
}

const useStyles = makeStyles(() => ({
  block: { marginTop: spacing(3) },
  item: { marginTop: spacing(2) },
  row: { flexDirection: 'row', gap: 8, flexWrap: 'wrap', marginTop: spacing(2) },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  fill: { flex: 1 },
  name: { ...type.body, fontWeight: '700', color: colors.text },
  muted: { ...type.small, color: colors.textDim, marginTop: 4 },
  body: { ...type.body, color: colors.text, marginTop: 4, flexShrink: 1 },
  status: { color: colors.brand, fontWeight: '700', fontSize: fs(12.5) },
}));
