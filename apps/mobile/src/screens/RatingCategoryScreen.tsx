import React, { useCallback, useState } from 'react';
import { View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { colors } from '../theme';
import { Banner, Button, EmptyState, Field, Lede, Loading, SectionTitle } from '../components/ui';
import { Select } from '../components/inputs';
import { Screen } from '../components/Screen';
import { Ionicons } from '../components/icons';
import { portal } from '../api/portal';
import type { AppScreenProps } from '../navigation/types';
import { RequestCard, day, useFormStyles } from './FormsKit';

/* =============================================================================
 * RATING CATEGORY (build 24), reached from My Account with My Rates.
 *
 * An owner applies to change the category their land is rated in, saying how
 * it is used. Only the resident's own assessments and applications.
 * ===========================================================================*/
const STATUS: Record<string, string> = { open: 'With the council', under_review: 'Being reviewed', upheld: 'Category changed', rejected: 'Not changed', withdrawn: 'Withdrawn' };

export function RatingCategoryScreen(_props: AppScreenProps<'RatingCategory'>) {
  const styles = useFormStyles();
  const [data, setData] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [f, setF] = useState<Record<string, any>>({});
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => { try { setError(null); setData(await portal.myRatingCategory()); } catch (e: any) { setData({ assessments: [], categories: [], applications: [] }); setError(e?.message || 'Could not load this.'); } }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const set = (k: string, v: any) => setF((p) => ({ ...p, [k]: v }));
  const send = async () => {
    setBusy(true); setError(null);
    try { const r = await portal.askRatingCategory({ assessmentId: f.assessmentId, requestedCategoryId: f.requestedCategoryId, reasons: f.reasons }); setDone(`${r.referenceNumber}: your application is with the council${r.dueOn ? `, which aims to decide it by ${day(r.dueOn)}` : ''}.`); setAsking(false); setF({}); load(); }
    catch (e: any) { setError(e?.message || 'It could not be sent.'); } finally { setBusy(false); }
  };
  const withdraw = async (a: any) => { setError(null); try { await portal.withdrawRatingCategory(a.id); setDone(`${a.referenceNumber} withdrawn.`); load(); } catch (e: any) { setError(e?.message || 'It could not be withdrawn.'); } };
  const chosen = (data?.assessments || []).find((a: any) => a.id === f.assessmentId);

  if (asking) {
    return (
      <Screen title="Change of category" onBack={() => setAsking(false)} footerNote={<Banner kind="error">{error}</Banner>}
        footer={<View style={styles.row}><Button title="Cancel" variant="ghost" onPress={() => setAsking(false)} style={styles.fill} /><Button title="Send" busy={busy} onPress={send} style={styles.fill} /></View>}>
        <Select label="Assessment" value={f.assessmentId || null} options={data.assessments.map((a: any) => ({ value: a.id, label: `${a.assessmentNumber}, ${a.address || ''}` }))} onChange={(v) => set('assessmentId', v)} placeholder="Choose the assessment" />
        {chosen && <Lede>{`Now rated as ${chosen.category || 'no category'}.`}</Lede>}
        <Select label="The category it should be" value={f.requestedCategoryId || null} options={data.categories.filter((c: any) => !chosen || c.id !== chosen.categoryId).map((c: any) => ({ value: c.id, label: c.name }))} onChange={(v) => set('requestedCategoryId', v)} placeholder="Choose the category" />
        <Field label="How the land is used, and why it belongs in that category" multiline value={f.reasons || ''} onChangeText={(v) => set('reasons', v)} />
      </Screen>
    );
  }
  const apps = data?.applications || [];
  return (
    <Screen title="Rating category" refreshing={false} onRefresh={load}>
      <Banner kind="success">{done}</Banner>
      <Banner kind="error">{error}</Banner>
      {data === null ? <Loading label="Loading…" /> : (<>
        <Lede>If your land is used differently from the category it is rated in, you can ask the council to change it.</Lede>
        {data.assessments.map((a: any) => <Lede key={a.id}>{`${a.assessmentNumber}, ${a.address || ''}: ${a.category || 'no category'}`}</Lede>)}
        {data.assessments.length ? <Button title="Apply for a change" onPress={() => { setDone(null); setF({}); setAsking(true); }} /> : <Lede>There is no rates assessment on your account.</Lede>}
        <SectionTitle>My applications</SectionTitle>
        {!apps.length && <EmptyState icon={<Ionicons name="home-outline" size={40} color={colors.brandLight} />} title="No applications" body="An application you make shows here, with the decision." />}
        {apps.map((a: any) => (
          <RequestCard key={a.id} title={`${a.previousCategory || 'None'} to ${a.requestedCategory}`} status={STATUS[a.status] || a.status}
            lines={[`${a.referenceNumber}, ${a.assessmentNumber}${a.effectiveFrom ? `, from ${day(a.effectiveFrom)}` : ''}`, a.outcome]} onWithdraw={a.canWithdraw ? () => withdraw(a) : undefined} />
        ))}
      </>)}
    </Screen>
  );
}
