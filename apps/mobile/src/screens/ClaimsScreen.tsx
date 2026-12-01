import React, { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { colors, spacing, type, makeStyles, fs } from '../theme';
import { Banner, Button, Card, EmptyState, Field, Lede, Loading, SectionTitle } from '../components/ui';
import { Select } from '../components/inputs';
import { DateField } from '../components/Calendar';
import { Screen } from '../components/Screen';
import { Ionicons } from '../components/icons';
import { portal } from '../api/portal';
import type { AppScreenProps } from '../navigation/types';

/* =============================================================================
 * CLAIMS AGAINST THE COUNCIL (build 21c), reached from My Account.
 *
 * Damage to property or a vehicle, an injury, or another loss the resident
 * says the council caused. The council investigates, may refer it to its
 * insurer, and tells the resident the outcome with reasons. Only their own.
 * ===========================================================================*/
const day = (v?: string | null) => (v ? new Date(`${String(v).slice(0, 10)}T00:00:00`).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const money = (n: any) => `$${Number(n || 0).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const KINDS = [{ value: 'property_damage', label: 'Damage to my property' }, { value: 'vehicle_damage', label: 'Damage to my vehicle' }, { value: 'personal_injury', label: 'An injury' }, { value: 'other', label: 'Another loss' }];
const STATUS: Record<string, string> = { lodged: 'With the council', investigating: 'Being investigated', with_insurer: 'With the council’s insurer', accepted: 'Accepted', part_accepted: 'Accepted in part', denied: 'Denied', withdrawn: 'Withdrawn' };

export function ClaimsScreen(_props: AppScreenProps<'Claims'>) {
  const styles = useStyles();
  const [rows, setRows] = useState<any[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [making, setMaking] = useState(false);
  const [f, setF] = useState<Record<string, any>>({});
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => { try { setError(null); setRows(await portal.myClaims()); } catch (e: any) { setRows([]); setError(e?.message || 'Could not load your claims.'); } }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const set = (k: string, v: any) => setF((p) => ({ ...p, [k]: v }));
  const send = async () => {
    setBusy(true); setError(null);
    try { const r = await portal.lodgeClaim({ kind: f.kind, incidentOn: f.incidentOn, location: f.location, description: f.description, amountClaimed: f.amount || undefined }); setDone(`${r.claimNumber}: your claim is with the council. Keep any photos, quotes and receipts; the council or its insurer may ask for them.`); setMaking(false); setF({}); load(); }
    catch (e: any) { setError(e?.message || 'The claim could not be sent.'); } finally { setBusy(false); }
  };
  const withdraw = async (k: any) => { setError(null); try { await portal.withdrawClaim(k.id); setDone(`${k.claimNumber} withdrawn.`); load(); } catch (e: any) { setError(e?.message || 'It could not be withdrawn.'); } };

  if (making) {
    return (
      <Screen title="Make a claim" onBack={() => setMaking(false)} footerNote={<Banner kind="error">{error}</Banner>}
        footer={<View style={styles.row}><Button title="Cancel" variant="ghost" onPress={() => setMaking(false)} style={styles.fill} /><Button title="Send claim" busy={busy} onPress={send} style={styles.fill} /></View>}>
        <Lede>Tell the council what happened. It will look into it and may refer it to its insurer.</Lede>
        <Select label="What happened" value={f.kind || null} options={KINDS} onChange={(v) => set('kind', v)} placeholder="Choose one" />
        <DateField label="When it happened" value={f.incidentOn || null} onChange={(v) => set('incidentOn', v)} placeholder="DD/MM/YYYY" allowPast />
        <Field label="Where it happened" value={f.location || ''} onChangeText={(v) => set('location', v)} placeholder="For example, outside 12 Example Street" />
        <Field label="What happened, and what the council did or did not do" multiline value={f.description || ''} onChangeText={(v) => set('description', v)} />
        <Field label="Amount you are claiming, if known" keyboardType="decimal-pad" value={f.amount || ''} onChangeText={(v) => set('amount', v.replace(/[^\d.]/g, ''))} />
      </Screen>
    );
  }
  return (
    <Screen title="Claims" refreshing={false} onRefresh={load}>
      <Banner kind="success">{done}</Banner>
      <Banner kind="error">{error}</Banner>
      {rows === null ? <Loading label="Loading…" /> : (<>
        <Lede>Claim against the council for damage, loss or injury you believe it caused.</Lede>
        <Button title="Make a claim" onPress={() => { setDone(null); setF({}); setMaking(true); }} />
        <SectionTitle>My claims</SectionTitle>
        {!rows.length && <EmptyState icon={<Ionicons name="shield-outline" size={40} color={colors.brandLight} />} title="No claims" body="Claims you make show here with their progress and outcome." />}
        {rows.map((k: any) => (
          <Card key={k.id} style={styles.block}>
            <View style={styles.rowBetween}><Text style={styles.name}>{(KINDS.find((x) => x.value === k.kind) || { label: k.kind }).label}</Text><Text style={styles.status}>{STATUS[k.status] || k.status}</Text></View>
            <Text style={styles.body}>{day(k.incidentOn)}, {k.location}</Text>
            <Text style={styles.muted}>{k.claimNumber}{k.amountClaimed != null ? `, ${money(k.amountClaimed)} claimed` : ''}{k.amountAccepted != null ? `, ${money(k.amountAccepted)} accepted` : ''}</Text>
            {k.decisionNote && <Text style={styles.body}>{k.decisionNote}</Text>}
            {k.canWithdraw && <Button title="Withdraw" variant="ghost" onPress={() => withdraw(k)} />}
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
