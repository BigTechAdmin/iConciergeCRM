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
 * YOUR PERSONAL INFORMATION (build 24), reached from My Account.
 *
 * See what the council holds about you, have it corrected, ask whether the
 * council holds information about you, or ask for your name and address to be
 * withheld from the council's public registers. A right, so not behind a module
 * switch. Only the resident's own requests.
 * ===========================================================================*/
const KINDS = [
  { value: 'access', label: 'See the information the council holds about me' },
  { value: 'alteration', label: 'Correct information about me' },
  { value: 'holds', label: 'Ask whether the council holds information about me' },
  { value: 'suppression', label: 'Withhold my name and address from public registers' },
];
const KIND: Record<string, string> = Object.fromEntries(KINDS.map((k) => [k.value, k.label]));
const STATUS: Record<string, string> = { lodged: 'With the council', in_progress: 'Being worked on', completed: 'Answered', declined: 'Not granted', withdrawn: 'Withdrawn' };

export function PersonalInfoScreen(_props: AppScreenProps<'PersonalInfo'>) {
  const styles = useFormStyles();
  const [rows, setRows] = useState<any[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [f, setF] = useState<Record<string, any>>({});
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => { try { setError(null); setRows(await portal.myPersonalInfo()); } catch (e: any) { setRows([]); setError(e?.message || 'Could not load this.'); } }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const set = (k: string, v: any) => setF((p) => ({ ...p, [k]: v }));
  const send = async () => {
    setBusy(true); setError(null);
    try { const r = await portal.askPersonalInfo({ kind: f.kind, detail: f.detail, wantedChange: f.wantedChange, registers: f.registers }); setDone(`${r.requestNumber}: your request is with the council${r.dueOn ? `, which aims to answer by ${day(r.dueOn)}` : ''}.`); setAsking(false); setF({}); load(); }
    catch (e: any) { setError(e?.message || 'It could not be sent.'); } finally { setBusy(false); }
  };
  const withdraw = async (r: any) => { setError(null); try { await portal.withdrawPersonalInfo(r.id); setDone(`${r.requestNumber} withdrawn.`); load(); } catch (e: any) { setError(e?.message || 'It could not be withdrawn.'); } };

  if (asking) {
    return (
      <Screen title="New request" onBack={() => setAsking(false)} footerNote={<Banner kind="error">{error}</Banner>}
        footer={<View style={styles.row}><Button title="Cancel" variant="ghost" onPress={() => setAsking(false)} style={styles.fill} /><Button title="Send" busy={busy} onPress={send} style={styles.fill} /></View>}>
        <Select label="What you are asking for" value={f.kind || null} options={KINDS} onChange={(v) => set('kind', v)} placeholder="Choose" />
        <Field label={f.kind === 'alteration' ? 'Which information is wrong' : f.kind === 'suppression' ? 'Why your details should be withheld' : 'The information you are asking about'} multiline value={f.detail || ''} onChangeText={(v) => set('detail', v)} />
        {f.kind === 'alteration' && <Field label="What it should be" multiline value={f.wantedChange || ''} onChangeText={(v) => set('wantedChange', v)} />}
        {f.kind === 'suppression' && <Field label="Which registers, if you know" value={f.registers || ''} onChangeText={(v) => set('registers', v)} placeholder="For example, the register of development consents" />}
      </Screen>
    );
  }
  return (
    <Screen title="Personal information" refreshing={false} onRefresh={load}>
      <Banner kind="success">{done}</Banner>
      <Banner kind="error">{error}</Banner>
      {rows === null ? <Loading label="Loading…" /> : (<>
        <Lede>Ask to see what the council holds about you, have it corrected, or have your name and address withheld from public registers.</Lede>
        <Button title="Make a request" onPress={() => { setDone(null); setF({}); setAsking(true); }} />
        <SectionTitle>My requests</SectionTitle>
        {!rows.length && <EmptyState icon={<Ionicons name="shield-checkmark-outline" size={40} color={colors.brandLight} />} title="No requests" body="A request you make shows here, with the council's answer." />}
        {rows.map((r) => (
          <RequestCard key={r.id} title={KIND[r.kind] || r.kind} status={STATUS[r.status] || r.status}
            lines={[`${r.requestNumber}${r.dueOn && ['lodged', 'in_progress'].includes(r.status) ? `, answer by ${day(r.dueOn)}` : ''}`, r.response, r.decisionNote]}
            onWithdraw={r.canWithdraw ? () => withdraw(r) : undefined} />
        ))}
      </>)}
    </Screen>
  );
}
