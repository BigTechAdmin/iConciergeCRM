import React, { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { colors, spacing, type, makeStyles, fs } from '../theme';
import { Banner, Button, Card, EmptyState, Field, Lede, Loading } from '../components/ui';
import { DateField } from '../components/Calendar';
import { Screen } from '../components/Screen';
import { Ionicons } from '../components/icons';
import { portal } from '../api/portal';
import type { AppScreenProps } from '../navigation/types';

/* =============================================================================
 * BONDS AND DEPOSITS (build 21a).
 *
 * The bonds, deposits and securities the council holds for the resident (from
 * the Trust Register), and claiming one back once the works are finished. The
 * app never asks for a bank account: the council calls the resident on the
 * number it already holds to confirm where to pay, which is the defence
 * against a refund being redirected by a forged email or form.
 * ===========================================================================*/
const day = (v?: string | null) => (v ? new Date(`${String(v).slice(0, 10)}T00:00:00`).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const money = (n: any) => `$${Number(n || 0).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const CLAIM: Record<string, string> = { lodged: 'Claim with the council', inspecting: 'Inspection booked', refund_raised: 'Refund on its way', declined: 'Claim declined', withdrawn: 'Claim withdrawn' };
const HOLD: Record<string, string> = { held: 'Held', released: 'Refunded', forfeited: 'Kept by the council', transferred: 'Transferred' };

export function MyBondsScreen(_props: AppScreenProps<'MyBonds'>) {
  const styles = useStyles();
  const [data, setData] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [claiming, setClaiming] = useState<any | null>(null);
  const [finished, setFinished] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => { try { setError(null); setData(await portal.myBonds()); } catch (e: any) { setData({ bonds: [], claims: [] }); setError(e?.message || 'Could not load your bonds.'); } }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const claim = async () => {
    setBusy(true); setError(null);
    try {
      const r = await portal.claimBond(claiming.id, { worksCompletedOn: finished || undefined, note: note || undefined });
      setDone(`Your claim ${r.claimNumber} is with the council. They may inspect first, and will call you on the number they hold for you to confirm the account to pay into.`);
      setClaiming(null); setFinished(null); setNote(''); load();
    } catch (e: any) { setError(e?.message || 'The claim could not be made.'); } finally { setBusy(false); }
  };
  const withdraw = async (c: any) => { setError(null); try { await portal.withdrawBondClaim(c.id); setDone(`Claim ${c.claimNumber} withdrawn.`); load(); } catch (e: any) { setError(e?.message || 'It could not be withdrawn.'); } };

  if (claiming) {
    return (
      <Screen title="Claim a bond back" onBack={() => setClaiming(null)} footerNote={<Banner kind="error">{error}</Banner>}
        footer={<View style={styles.row}><Button title="Cancel" variant="ghost" onPress={() => setClaiming(null)} style={styles.fill} /><Button title="Send claim" busy={busy} onPress={claim} style={styles.fill} /></View>}>
        <Lede>{claiming.reference}: {money(claiming.balance)} held{claiming.address ? ` for ${claiming.address}` : ''}. Tell the council the works are finished. You will not be asked for bank details here: the council will call you to confirm where to pay.</Lede>
        <DateField label="When the works were finished" value={finished} onChange={setFinished} placeholder="DD/MM/YYYY" allowPast />
        <Field label="Anything the council should know" multiline value={note} onChangeText={setNote} placeholder="For example, the footpath has been restored" />
      </Screen>
    );
  }
  const bonds = data?.bonds || [], claims = data?.claims || [];
  return (
    <Screen title="Bonds and deposits" refreshing={false} onRefresh={load}>
      <Banner kind="success">{done}</Banner>
      <Banner kind="error">{error}</Banner>
      {data === null ? <Loading label="Loading…" /> : !bonds.length ? (
        <EmptyState icon={<Ionicons name="shield-checkmark-outline" size={40} color={colors.brandLight} />} title="The council holds no bonds for you" body="Bonds paid for works, venue hire or approvals show here, and can be claimed back once the work is done." />
      ) : null}
      {bonds.map((b: any) => {
        const c = claims.find((x: any) => x.id === b.claimId);
        const open = c && ['lodged', 'inspecting'].includes(c.status);
        return (
          <Card key={b.id} style={styles.block}>
            <View style={styles.rowBetween}><Text style={styles.name}>{b.description || b.reference}</Text><Text style={styles.status}>{HOLD[b.status] || b.status}</Text></View>
            <Text style={styles.body}>{money(b.balance)} {b.kind}{b.address ? `, ${b.address}` : ''}</Text>
            <Text style={styles.muted}>{b.reference}, paid {day(b.receivedDate)}</Text>
            {c && <Text style={c.status === 'declined' ? styles.bad : styles.body}>{CLAIM[c.status] || c.status}{c.inspectionOn ? `, ${day(c.inspectionOn)}` : ''}{c.refundAmount ? `: ${money(c.refundAmount)}` : ''}{c.decisionNote ? `. ${c.decisionNote}` : ''}</Text>}
            {b.status === 'held' && !open && <Button title="Claim it back" variant="ghost" onPress={() => { setDone(null); setClaiming(b); }} />}
            {c?.status === 'lodged' && <Button title="Withdraw my claim" variant="ghost" onPress={() => withdraw(c)} />}
          </Card>
        );
      })}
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
  status: { color: colors.brand, fontWeight: '700', fontSize: fs(12.5) },
}));
