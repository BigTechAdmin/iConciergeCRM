import React, { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { colors, spacing, type, makeStyles, fs } from '../theme';
import { Banner, Button, Card, EmptyState, Field, Lede, Loading, SectionTitle } from '../components/ui';
import { DateField } from '../components/Calendar';
import { Screen } from '../components/Screen';
import { Ionicons } from '../components/icons';
import { portal } from '../api/portal';
import type { AppScreenProps } from '../navigation/types';

/* =============================================================================
 * WORKERS COMPENSATION (build 19b).
 *
 * For an employer: their registration in the scheme, each policy year's
 * deposit and adjustment, declaring the actual wages once a year ends, and who
 * has claimed (never the injury or the payments). For a worker: their own
 * claims, the decision and what has been paid, and lodging a claim by giving
 * the employer's ABN or scheme number. Employers are never listed.
 * ===========================================================================*/
const day = (v?: string | null) => (v ? new Date(`${String(v).slice(0, 10)}T00:00:00`).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const money = (n: any) => `$${Number(n || 0).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const CSTATUS: Record<string, string> = { lodged: 'With the council', accepted: 'Accepted', declined: 'Declined', closed: 'Closed' };

export function MyWorkersCompScreen(_props: AppScreenProps<'MyWorkersComp'>) {
  const styles = useStyles();
  const [data, setData] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [mode, setMode] = useState<'' | 'declare' | 'claim'>('');
  const [policy, setPolicy] = useState<any | null>(null);
  const [wages, setWages] = useState(''); const [workers, setWorkers] = useState('');
  const [ref, setRef] = useState(''); const [injuryDate, setInjuryDate] = useState<string | null>(null); const [injury, setInjury] = useState(''); const [late, setLate] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => { try { setError(null); setData(await portal.myWorkersComp()); } catch (e: any) { setData({ employers: [], claims: [] }); setError(e?.message || 'Could not load your workers compensation records.'); } }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const back = () => { setMode(''); setError(null); };
  const declare = async () => {
    setBusy(true); setError(null);
    try {
      const r = await portal.declareWages(policy.id, { declaredWages: wages, declaredWorkers: workers || undefined });
      setDone(r.adjustment > 0 ? `Thank you. For ${r.policyYear} there is ${money(r.adjustment)} more to pay, which is on your account in My invoices.` : r.adjustment < 0 ? `Thank you. For ${r.policyYear} you paid ${money(-r.adjustment)} too much, which is credited to your account.` : `Thank you. For ${r.policyYear} the deposit was right, so there is nothing more to pay.`);
      setMode(''); setWages(''); setWorkers(''); load();
    } catch (e: any) { setError(e?.message || 'The declaration could not be made.'); } finally { setBusy(false); }
  };
  const lodge = async () => {
    setBusy(true); setError(null);
    try { const r = await portal.lodgeWorkersCompClaim({ employerRef: ref, injuryDate, injury, lateReason: late || undefined }); setDone(`Your claim ${r.claimNumber} is lodged. The council will contact you, and the decision will show here.`); setMode(''); setRef(''); setInjuryDate(null); setInjury(''); setLate(''); load(); }
    catch (e: any) { setError(e?.message || 'The claim could not be lodged.'); } finally { setBusy(false); }
  };

  if (mode === 'declare' && policy) {
    return (
      <Screen title={`Declare wages ${policy.policyYear}`} onBack={back} footerNote={<Banner kind="error">{error}</Banner>}
        footer={<View style={styles.row}><Button title="Cancel" variant="ghost" onPress={back} style={styles.fill} /><Button title="Declare" busy={busy} disabled={!wages.trim()} onPress={declare} style={styles.fill} /></View>}>
        <Lede>Give the wages you actually paid from 1 July to 30 June. The premium is worked out again on them, and any difference from your deposit of {money(policy.depositPremium)} is charged or credited.</Lede>
        <Field label="Actual wages paid" required keyboardType="numeric" value={wages} onChangeText={setWages} />
        <Field label="Number of workers" keyboardType="numeric" value={workers} onChangeText={setWorkers} />
      </Screen>
    );
  }
  if (mode === 'claim') {
    return (
      <Screen title="Lodge a claim" onBack={back} footerNote={<Banner kind="error">{error}</Banner>}
        footer={<View style={styles.row}><Button title="Cancel" variant="ghost" onPress={back} style={styles.fill} /><Button title="Lodge" busy={busy} disabled={!ref.trim() || !injuryDate || !injury.trim()} onPress={lodge} style={styles.fill} /></View>}>
        <Lede>If you were hurt at work, lodge your claim here. You will find your employer’s ABN or workers compensation number on your payslip or the notice at your workplace.</Lede>
        <Field label="Employer’s ABN or employer number" required value={ref} onChangeText={setRef} autoCapitalize="characters" />
        <DateField label="Date you were hurt" value={injuryDate} onChange={setInjuryDate} placeholder="DD/MM/YYYY" allowPast />
        <Field label="What happened, and your injury" required multiline value={injury} onChangeText={setInjury} />
        <Field label="If this was a while ago, why you are lodging now" multiline value={late} onChangeText={setLate} />
      </Screen>
    );
  }
  const employers = data?.employers || [], claims = data?.claims || [];
  return (
    <Screen title="Workers comp" refreshing={false} onRefresh={load}>
      <Banner kind="success">{done}</Banner>
      <Banner kind="error">{error}</Banner>
      <Button title="Lodge a claim" onPress={() => { setDone(null); setError(null); setMode('claim'); }} />
      {data === null ? <Loading label="Loading…" /> : !employers.length && !claims.length ? (
        <EmptyState icon={<Ionicons name="medkit-outline" size={40} color={colors.brandLight} />} title="No workers compensation records are held for you"
          body="Employers are registered in the scheme by the council. If you were hurt at work, you can lodge a claim here." />
      ) : null}
      {!!claims.length && <SectionTitle>My claims</SectionTitle>}
      {claims.map((c: any) => (<Card key={c.id} style={styles.block}>
        <View style={styles.rowBetween}><Text style={styles.name}>Claim {c.claimNumber}</Text><Text style={[styles.status, c.status === 'declined' && styles.badText]}>{CSTATUS[c.status] || c.status}</Text></View>
        <Text style={styles.body}>{c.employerName}, hurt {day(c.injuryDate)}</Text>
        <Text style={styles.muted}>{c.injury}</Text>
        {!!c.decisionNote && <Text style={styles.body}>{c.status === 'declined' ? 'Reason' : 'Note'}: {c.decisionNote}</Text>}
        {c.paid > 0 && <Text style={styles.body}>Paid so far: {money(c.paid)}</Text>}
        {c.payments.map((p: any, i: number) => <Text key={i} style={styles.muted}>{day(p.paidOn)} {p.kindLabel}{p.periodFrom ? ` (${day(p.periodFrom)} to ${day(p.periodTo)})` : ''}: {money(p.amount)}</Text>)}
      </Card>))}
      {employers.map((e: any) => (<View key={e.id}>
        <SectionTitle>{e.employerName}</SectionTitle>
        <Card style={styles.block}>
          <Text style={styles.body}>Employer {e.employerNumber}, {e.industry}</Text>
          {e.status !== 'registered' && <Text style={styles.bad}>{e.status === 'ceased' ? 'Ceased' : 'Cancelled'}</Text>}
          {e.policies.map((p: any) => (<View key={p.id} style={styles.policy}>
            <Text style={styles.name}>Policy {p.policyYear}</Text>
            <Text style={styles.body}>Deposit {money(p.depositPremium)} on estimated wages of {money(p.estimatedWages)}</Text>
            {p.status === 'adjusted' ? <Text style={styles.body}>Declared wages {money(p.declaredWages)}, premium {money(p.finalPremium)} ({p.adjustment > 0 ? `${money(p.adjustment)} more` : p.adjustment < 0 ? `${money(-p.adjustment)} credited` : 'no change'})</Text>
              : p.canDeclare ? <><Text style={p.declarationOverdue ? styles.bad : styles.body}>Your actual wages are due{p.declareBy ? ` by ${day(p.declareBy)}` : ''}.</Text><Button title="Declare the wages" variant="ghost" onPress={() => { setDone(null); setPolicy(p); setMode('declare'); }} /></>
              : <Text style={styles.muted}>The wages are declared after {day(p.yearEnds)}.</Text>}
          </View>))}
          {!!e.claims.length && <Text style={styles.label}>Claims against this employer</Text>}
          {e.claims.map((c: any, i: number) => <Text key={i} style={styles.muted}>{c.claimNumber} {c.workerName}, {day(c.injuryDate)}: {CSTATUS[c.status] || c.status}</Text>)}
        </Card>
      </View>))}
    </Screen>
  );
}

const useStyles = makeStyles(() => ({
  block: { marginTop: spacing(3) },
  row: { flexDirection: 'row', gap: 10 },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  fill: { flex: 1 },
  policy: { marginTop: spacing(3), paddingTop: spacing(2), borderTopWidth: 1, borderTopColor: colors.line },
  name: { ...type.body, fontWeight: '700', color: colors.text, flexShrink: 1 },
  muted: { ...type.small, color: colors.textDim, marginTop: 4 },
  body: { ...type.body, color: colors.text, marginTop: 4 },
  bad: { ...type.body, color: colors.danger, marginTop: 4 },
  badText: { color: colors.danger },
  status: { color: colors.brand, fontWeight: '700', fontSize: fs(12.5) },
  label: { ...type.small, color: colors.textDim, marginTop: spacing(3), fontWeight: '600' },
}));
