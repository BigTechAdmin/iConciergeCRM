import React, { useCallback, useState } from 'react';
import { View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { colors } from '../theme';
import { Banner, Button, EmptyState, Field, Lede, Loading, SectionTitle } from '../components/ui';
import { CheckRow, Select } from '../components/inputs';
import { DateField } from '../components/Calendar';
import { Screen } from '../components/Screen';
import { Ionicons } from '../components/icons';
import { portal } from '../api/portal';
import type { AppScreenProps } from '../navigation/types';
import { RequestCard, useFormStyles } from './FormsKit';

/* =============================================================================
 * RATE REBATES (build 24), reached from My Account with My Rates.
 *
 * The council's own voluntary rebates it offers in the app, such as a seniors
 * health card rebate or a subsidy for a community organisation, each asking
 * for the evidence it needs. Only the resident's own assessments and
 * applications; a card number comes back masked.
 * ===========================================================================*/
const STATUS: Record<string, string> = { lodged: 'With the council', approved: 'Approved', declined: 'Not approved', withdrawn: 'Withdrawn' };

export function RateRebatesScreen(_props: AppScreenProps<'RateRebates'>) {
  const styles = useFormStyles();
  const [data, setData] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [rebate, setRebate] = useState<any | null>(null);
  const [f, setF] = useState<Record<string, any>>({});
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => { try { setError(null); setData(await portal.myRateRebates()); } catch (e: any) { setData({ rebates: [], assessments: [], applications: [] }); setError(e?.message || 'Could not load this.'); } }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const set = (k: string, v: any) => setF((p) => ({ ...p, [k]: v }));
  const send = async () => {
    setBusy(true); setError(null);
    try { const r = await portal.askRateRebate({ rebateId: rebate.id, assessmentId: f.assessmentId, cardNumber: f.cardNumber, cardExpiry: f.cardExpiry, organisationName: f.organisationName, organisationAbn: f.organisationAbn, organisationPurpose: f.organisationPurpose, declared: !!f.declared }); setDone(`${r.applicationNumber}: your application is with the council.`); setRebate(null); setF({}); load(); }
    catch (e: any) { setError(e?.message || 'It could not be sent.'); } finally { setBusy(false); }
  };
  const withdraw = async (a: any) => { setError(null); try { await portal.withdrawRateRebate(a.id); setDone(`${a.applicationNumber} withdrawn.`); load(); } catch (e: any) { setError(e?.message || 'It could not be withdrawn.'); } };

  if (rebate) {
    return (
      <Screen title="Apply for a rebate" onBack={() => setRebate(null)} footerNote={<Banner kind="error">{error}</Banner>}
        footer={<View style={styles.row}><Button title="Cancel" variant="ghost" onPress={() => setRebate(null)} style={styles.fill} /><Button title="Send" busy={busy} onPress={send} style={styles.fill} /></View>}>
        <Lede>{`${rebate.name}. ${rebate.description || ''}`}</Lede>
        <Select label="Assessment" value={f.assessmentId || null} options={data.assessments.map((a: any) => ({ value: a.id, label: `${a.assessmentNumber}, ${a.address || ''}` }))} onChange={(v) => set('assessmentId', v)} placeholder="Choose the assessment" />
        {rebate.evidenceKind === 'card' && <>
          <Field label="Card number" value={f.cardNumber || ''} onChangeText={(v) => set('cardNumber', v)} placeholder="123456789A" />
          <DateField label="Card expiry date" value={f.cardExpiry || null} onChange={(v) => set('cardExpiry', v)} placeholder="DD/MM/YYYY" />
        </>}
        {rebate.evidenceKind === 'organisation' && <>
          <Field label="Organisation name" value={f.organisationName || ''} onChangeText={(v) => set('organisationName', v)} />
          <Field label="ABN, if it has one" value={f.organisationAbn || ''} onChangeText={(v) => set('organisationAbn', v)} keyboardType="number-pad" />
          <Field label="What the organisation does and how it uses the land" multiline value={f.organisationPurpose || ''} onChangeText={(v) => set('organisationPurpose', v)} />
        </>}
        <CheckRow label="The details are true, and the council may check them" value={!!f.declared} onChange={(v) => set('declared', v)} />
      </Screen>
    );
  }
  const apps = data?.applications || [];
  return (
    <Screen title="Rate rebates" refreshing={false} onRefresh={load}>
      <Banner kind="success">{done}</Banner>
      <Banner kind="error">{error}</Banner>
      {data === null ? <Loading label="Loading…" /> : (<>
        {!data.rebates.length ? <Lede>The council does not offer other rebates in the app. The pensioner concession is in Account Details.</Lede>
          : <><Lede>Rebates the council offers on the rates. The pensioner concession is in Account Details.</Lede>
            {data.rebates.map((r: any) => <Button key={r.id} title={r.name} variant="ghost" onPress={() => { setDone(null); setF({}); setRebate(r); }} />)}</>}
        {!data.assessments.length && <Lede>There is no rates assessment on your account.</Lede>}
        <SectionTitle>My applications</SectionTitle>
        {!apps.length && <EmptyState icon={<Ionicons name="pricetag-outline" size={40} color={colors.brandLight} />} title="No applications" body="An application you make shows here, with the decision." />}
        {apps.map((a: any) => (
          <RequestCard key={a.id} title={a.rebate} status={STATUS[a.status] || a.status} lines={[`${a.applicationNumber}, ${a.assessmentNumber}${a.cardNumber ? `, card ${a.cardNumber}` : ''}`, a.decisionNote]} onWithdraw={a.canWithdraw ? () => withdraw(a) : undefined} />
        ))}
      </>)}
    </Screen>
  );
}
