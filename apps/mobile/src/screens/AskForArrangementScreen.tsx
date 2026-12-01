import React, { useCallback, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, spacing, type, makeStyles, fs } from '../theme';
import { Screen } from '../components/Screen';
import { DateField } from '../components/Calendar';
import { Banner, Button, Card, Field, Loading, SectionTitle } from '../components/ui';
import { FieldLabel, Select } from '../components/inputs';
import { portal } from '../api/portal';
import { money } from '../util/format';
import type { ResidentAccountFees } from '../api/types';
import type { AppScreenProps } from '../navigation/types';

/**
 * Asking the council to pay by instalments.
 *
 * ---- WHY THIS SCREEN IS WORTH HAVING -------------------------------------
 * It is the fourth of the four questions a council's accounts receivable team
 * takes all day, and it is the one where the person on the other end is already
 * trying. The moment it is recorded the council stops sending recovery notices
 * while somebody decides it, which means a debtor who asks here at nine o'clock
 * does not get a final notice in the afternoon's run.
 *
 * ---- WHAT IT IS CAREFUL NOT TO IMPLY -------------------------------------
 * That it is agreed. It is a PROPOSAL, a person at the council decides it, and
 * the screen says both of those before and after sending. A product that
 * confirmed an arrangement on the spot would be a product that had promised
 * something nobody at the council had agreed to, and the debtor would find out
 * when the demand arrived anyway.
 *
 * The council's own smallest instalment and longest term are enforced on the
 * server and the refusal carries the figure, so somebody offering less is told
 * what the council's figure is rather than having their offer quietly rounded.
 */

const FREQ = [
  { value: 'weekly', label: 'Every week' },
  { value: 'fortnightly', label: 'Every fortnight' },
  { value: 'monthly', label: 'Every month' },
  { value: 'quarterly', label: 'Every quarter' },
];
const PERIOD_DAYS: Record<string, number> = { weekly: 7, fortnightly: 14, monthly: 30.44, quarterly: 91 };

export function AskForArrangementScreen({ route, navigation }: AppScreenProps<'AskForArrangement'>) {
  const styles = useStyles();
  const { debtorId, accountName } = route.params;
  const [d, setD] = useState<ResidentAccountFees | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [f, setF] = useState<any>({ frequency: 'fortnightly', firstDueOn: '', instalmentAmount: '', note: '' });
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try { setError(null); setD(await portal.myAccountFees(debtorId)); }
    catch (e: any) { setError(e?.message || 'Could not load this account.'); }
  }, [debtorId]);
  useFocusEffect(useCallback(() => { if (!done) load(); }, [load, done]));

  async function send() {
    const amount = Number(f.instalmentAmount);
    if (!Number.isFinite(amount) || amount <= 0) {
      setError('Enter the amount you can pay each time.'); return;
    }
    if (!String(f.firstDueOn || '').trim()) {
      setError('Enter the date you can make the first payment.'); return;
    }
    setBusy(true); setError(null);
    try {
      const r = await portal.askForArrangement(debtorId, {
        instalmentAmount: amount,
        frequency: f.frequency,
        firstDueOn: String(f.firstDueOn).trim(),
        note: String(f.note || '').trim() || undefined,
      });
      setDone(`${r.arrangementNumber}. ${r.note}`);
    } catch (e: any) { setError(e?.message || 'Your proposal could not be sent.'); }
    finally { setBusy(false); }
  }

  if (done) {
    return (
      <Screen title="Asked for">
        <Card>
          <Text style={styles.name}>The council has your proposal</Text>
          <View style={styles.calloutQuiet}><Text style={styles.calloutBody}>{done}</Text></View>
        </Card>
        <Button title="Back to my invoices" onPress={() => navigation.navigate('MyInvoices')} />
      </Screen>
    );
  }

  if (!d) {
    return (
      <Screen title="Pay by instalments" scroll={false}>
        <Banner kind="error">{error}</Banner>
        {!error && <Loading label="Loading…" />}
      </Screen>
    );
  }

  const amount = Number(f.instalmentAmount);
  const months = Number.isFinite(amount) && amount > 0 && d.outstanding > 0
    ? Math.ceil((d.outstanding / amount) * (PERIOD_DAYS[f.frequency] || 14) / 30.44)
    : 0;

  return (
    <Screen title="Pay by instalments">
      <Banner kind="error">{error}</Banner>
      <Card>
        <Text style={styles.name}>{accountName || d.accountName}</Text>
        <Text style={styles.meta}>Account {d.debtorNumber}</Text>
        <View style={styles.rule} />
        <Row label="Owing now" value={money(d.outstanding)} />
      </Card>

      <View style={styles.calloutQuiet}>
        <Text style={styles.calloutBody}>
          Tell the council what you can afford and when you can start. A person at the council decides it, so this is
          a <Text style={styles.strong}>proposal and not an agreement</Text>. While it is being decided the council
          will not send you a recovery notice, and the amount owing does not change.
        </Text>
      </View>

      <SectionTitle>What you can do</SectionTitle>
      <Card>
        <Field label="Amount each time" keyboardType="decimal-pad" value={f.instalmentAmount}
          onChangeText={(t: string) => setF((s: any) => ({ ...s, instalmentAmount: t }))} />
        <Select label="How often" title="How often" value={f.frequency} options={FREQ}
          onChange={(v) => setF((s: any) => ({ ...s, frequency: v }))} />
        <FieldLabel>First payment on</FieldLabel>
        <DateField label="First payment on" value={f.firstDueOn || null} placeholder="DD/MM/YYYY"
          onChange={(t: string) => setF((s: any) => ({ ...s, firstDueOn: t }))} />
        <View style={styles.spacerPx16} />
        {months > 0 && (
          <View style={styles.calloutQuiet}>
            <Text style={styles.calloutBody}>
              At {money(amount)} {FREQ.find((x) => x.value === f.frequency)?.label.toLowerCase()} this would clear
              {' '}{money(d.outstanding)} in about <Text style={styles.strong}>{months} months</Text>. The council has
              its own limit on how long an arrangement may run and will tell you if this is outside it.
            </Text>
          </View>
        )}
        <Field label="Anything the council should know" multiline value={f.note}
          onChangeText={(t: string) => setF((s: any) => ({ ...s, note: t }))}
          placeholder="In your own words. It is what the person deciding this reads." />
        <Button title={busy ? 'Sending…' : 'Send it to the council'} onPress={send} disabled={busy} />
      </Card>

      <View style={styles.calloutQuiet}>
        <Text style={styles.calloutBody}>
          If the council agrees, keeping to the instalments keeps you out of its recovery process. If something
          changes, contact the council <Text style={styles.strong}>before</Text> a payment is missed rather than
          after: an arrangement that is kept to is worth far more to you than one that is agreed and broken.
        </Text>
      </View>
    </Screen>
  );
}

function Row({ label, value }: { label: string; value: any }) {
  const styles = useStyles();
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={styles.rowValue}>{value ?? '—'}</Text>
    </View>
  );
}

const useStyles = makeStyles(() => ({
  name: { ...(type.h3 as any), color: colors.text },
  meta: { color: colors.textDim, fontSize: fs(12.5), lineHeight: 18, marginTop: 2 },
  strong: { fontWeight: '700' },
  rule: { height: 1, backgroundColor: colors.line, marginVertical: spacing(2), borderRadius: radius.sm },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', paddingVertical: 3 },
  rowLabel: { color: colors.textDim, fontSize: fs(13), flex: 1, paddingRight: spacing(3) },
  rowValue: { color: colors.text, fontSize: fs(13.5), textAlign: 'right', flexShrink: 1 },
  calloutQuiet: { backgroundColor: colors.bg, borderRadius: radius.md, padding: spacing(3), marginBottom: spacing(2) },
  calloutBody: { color: colors.text, fontSize: fs(13.5), lineHeight: 20 },
  /* moved from inline styles (Styling R3) */
  spacerPx16: { height: 16 },
}));
