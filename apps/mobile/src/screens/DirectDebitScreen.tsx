import React, { useCallback, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, spacing, type, makeStyles, status, fs } from '../theme';
import { Screen } from '../components/Screen';
import { Banner, Button, Card, EmptyState, Field, Loading } from '../components/ui';
import { ContactCouncilButton } from '../components/ContactLink';
import { StepUpPrompt, isStepUp, stepUpMessage } from '../components/StepUp';
import { CheckRow, FieldLabel } from '../components/inputs';
import { Ionicons } from '../components/icons';
import { portal } from '../api/portal';
import { prettyStatus } from '../util/format';
import { useAuth } from '../auth/AuthContext';
import type { AppScreenProps } from '../navigation/types';

/* HOW THE DIRECT DEBIT PAYS (crm-2026-11-05d). Smoothing was the only way
   on offer; the other two are how most ratepayers actually pay, and they take
   whatever the rates notice says, so they ask for no amount. */
const PLANS: Array<{ value: 'annual' | 'instalments' | 'smoothing'; label: string; body: string }> = [
  { value: 'annual', label: 'Annual rates', body: 'The full year in one payment, taken on the first due date on your rates notice.' },
  { value: 'instalments', label: 'Quarterly instalments', body: 'Each instalment on your rates notice, taken on its due date.' },
  { value: 'smoothing', label: 'Monthly (rates smoothing)', body: 'An amount you choose, taken every month, so the year is spread evenly.' },
];
const PLAN_LABEL: Record<string, string> = { annual: 'Annual rates', instalments: 'Quarterly instalments', fixed: 'Monthly (rates smoothing)' };
const money = (n: any) => `$${(Number(n) || 0).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const FREQ = [
  { value: 'weekly', label: 'Weekly' },
  { value: 'fortnightly', label: 'Fortnightly' },
  { value: 'monthly', label: 'Monthly' },
  { value: 'quarterly', label: 'Quarterly' },
  { value: 'annual', label: 'Annually' },
];

/** How often, said the way somebody would say it out loud under the amount box. */
const EVERY: Record<string, string> = {
  weekly: 'every week', fortnightly: 'every fortnight', monthly: 'every month',
  quarterly: 'every quarter', annual: 'once a year',
};

/**
 * Direct Debit — the resident sets up an automatic rates payment on their OWN
 * account. The full bank account number is never stored; only the last-3 masked
 * form is kept (handled server-side). Everything shown here is scoped to the
 * signed-in resident.
 */
export function DirectDebitScreen({ navigation }: AppScreenProps<'DirectDebit'>) {
  const styles = useStyles();
  const { isModuleOn } = useAuth();
  const [list, setList] = useState<any[]>([]);
  const [props, setProps] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const [f, setF] = useState<any>({ plan: 'instalments' });
  // The rates accounts this application pays: one or several, each with its
  // own smoothing amount when that plan is chosen.
  const [picked, setPicked] = useState<string[]>([]);
  const [amounts, setAmounts] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    try {
      const [dd, ass] = await Promise.all([portal.directDebits(), portal.assessments().catch(() => [])]);
      setList(dd || []);
      // One option per ASSESSMENT, not per property. A property can carry more
      // than one rates assessment, and the direct debit pays an assessment — so
      // choosing the property would leave the council guessing which account to
      // debit, on somebody's money.
      const opts = (ass || []).map((a: any) => ({
        value: a.id,
        label: a.property ? `${a.property} · ${a.assessmentNumber}` : a.assessmentNumber,
        levy: Number(a.currentLevy) || 0,
      }));
      setProps(opts);
      if (opts.length === 1) setPicked([opts[0].value]);
    } catch (e: any) { setMsg({ kind: 'error', text: e?.message || 'Could not load your direct debits.' }); }
    finally { setLoading(false); }
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  const set = (patch: any) => setF((s: any) => ({ ...s, ...patch }));

  /* The server's own sentence when it wants the password again, or null. See
     components/StepUp.tsx for why this is a question and not an error. */
  const [stepUp, setStepUp] = useState<string | null>(null);

  const submit = async () => {
    setMsg(null);
    // Checked here as well as on the server so the resident is told which box to
    // fix, beside the box. Each of these is refused by the save, and a mandate that
    // fails at the bank weeks later is a debit nobody can trace back to a typo.
    if (!f.accountHolder || !String(f.accountHolder).trim()) { setMsg({ kind: 'error', text: 'Enter the name the bank account is in.' }); return; }
    const chosen = props.length === 1 ? [props[0].value] : picked;
    if (!chosen.length) { setMsg({ kind: 'error', text: 'Tick at least one property for the direct debit to pay.' }); return; }
    if (String(f.bsb || '').replace(/\D/g, '').length !== 6) { setMsg({ kind: 'error', text: 'Enter the BSB as six digits, e.g. 062-000.' }); return; }
    const acct = String(f.accountNumber || '').replace(/\D/g, '');
    if (acct.length < 4) { setMsg({ kind: 'error', text: 'Enter your bank account number.' }); return; }
    // The amount is what turns a bank form into a payment schedule. Left blank, the
    // mandate was filed with no schedule attached, appeared in no staff queue, and
    // took no money — while the screen said the council would be in touch.
    const amt = (v: any) => Number(String(v || '').replace(/[^0-9.]/g, ''));
    if (f.plan === 'smoothing') {
      const missing = chosen.find((id) => !(amt(amounts[id]) > 0));
      if (missing) {
        const name = props.find((o) => o.value === missing)?.label || 'the property';
        setMsg({ kind: 'error', text: chosen.length > 1 ? `Enter the monthly amount for ${name}.` : 'Enter how much you would like taken each month.' }); return;
      }
    }
    setBusy(true);
    try {
      const res: any = await portal.addDirectDebit({
        // With exactly one account the server derives it; with several the picker
        // above is required, so this is never a silent guess at someone's money.
        assessmentId: chosen.length === 1 ? chosen[0] : null,
        assessmentIds: chosen,
        plan: f.plan,
        bankName: f.bankName, accountHolder: f.accountHolder, bsb: f.bsb,
        accountNumber: f.accountNumber, frequency: f.plan === 'smoothing' ? 'monthly' : undefined,
        amount: f.plan === 'smoothing' && chosen.length === 1 ? amt(amounts[chosen[0]]) : null,
        amounts: f.plan === 'smoothing' ? Object.fromEntries(chosen.map((id) => [id, amt(amounts[id])])) : undefined,
      });
      setF({ plan: 'instalments' }); setAmounts({}); if (props.length > 1) setPicked([]);
      // Say what will actually happen. The council verifies the bank details
      // before the first debit, so "set up" on its own would have people expecting
      // money to move on the next due date when it won't yet.
      setMsg({
        kind: 'success',
        text: res?.pendingVerification
          ? 'Your direct debit request has been received. The council will check your bank details and confirm before the first payment is taken.'
          : 'Your direct debit details have been saved. The council will be in touch to confirm the payment schedule.',
      });
      load();
    } catch (e: any) {
      /* THE ANSWERABLE REFUSAL. Pointing a direct debit at a bank account is
         one of the three acts the server will not take from a session that has
         been sitting open, and it says so in a form this screen can act on.
         Showing that message as an error would leave the resident holding a
         filled-in form and a sentence about a password with no box to type it
         into, so the box is what they get. Everything they typed stays exactly
         where it is: `submit` is simply called again once the session is
         proved. */
      if (isStepUp(e)) { setStepUp(stepUpMessage(e)); return; }
      setMsg({ kind: 'error', text: e?.message || 'Could not set up the direct debit.' });
    }
    finally { setBusy(false); }
  };

  const cancel = async (id: string) => {
    setBusy(true); setMsg(null);
    try { await portal.cancelDirectDebit(id); load(); }
    catch (e: any) { setMsg({ kind: 'error', text: e?.message || 'Could not cancel that direct debit.' }); }
    finally { setBusy(false); }
  };

  if (loading) return <Screen title="Direct Debit" scroll={false}><Loading label="Loading…" /></Screen>;

  // A direct debit pays a rates ACCOUNT. With none linked there is nothing for the
  // council to attach the mandate to, and the save refuses — so the form is not
  // offered at all. It used to be: the resident filled the whole thing in, was
  // thanked, and a mandate was filed against nothing, appearing in no staff queue
  // and never becoming a payment.
  if (props.length === 0) {
    return (
      <Screen title="Direct Debit">
        <Banner kind={msg?.kind || 'error'}>{msg?.text}</Banner>
        <EmptyState
          icon={<Ionicons name="card-outline" size={44} color={colors.brandLight} />}
          title="No rates account linked yet"
          body={isModuleOn('properties')
            ? 'A direct debit pays a rates account, and we can’t see one linked to you. Add your property and the council will link your rates account — then you can set this up.'
            : 'A direct debit pays a rates account, and we can’t see one linked to you. Contact the council and they’ll link your rates account — then you can set this up.'}
        />
        {/* Goes with My Properties. A council that has switched that module off
            has hidden the Add a Property screen, and this button was still
            offering it — so the message above names the other way in instead. */}
        {isModuleOn('properties') && (
          <Button title="Add a property" onPress={() => navigation.navigate('AddProperty')} style={styles.top3} />
        )}
        {/* "Contact the council and they'll link your rates account" is the
            whole of the way forward where My Properties is switched off. */}
        <ContactCouncilButton />
      </Screen>
    );
  }

  return (
    <Screen footerNote={<Banner kind={msg?.kind || 'error'}>{msg?.text}</Banner>} title="Direct Debit"
      footer={<Button title={busy ? 'Saving…' : 'Set up direct debit'} busy={busy} onPress={submit} />}>

      {stepUp && (
        <StepUpPrompt
          reason={stepUp}
          onDone={() => { setStepUp(null); void submit(); }}
          onCancel={() => setStepUp(null)}
        />
      )}

      {list.length > 0 && (
        <View style={styles.bottom4}>
          <Text style={styles.head}>YOUR DIRECT DEBITS</Text>
          {list.map((d) => (
            <Card key={d.id} style={styles.bottom2}>
              <View style={styles.rowBetweenCentred}>
                <Text style={styles.h3Ink}>{d.bankName || 'Bank account'}</Text>
                {/* Both of these were raw column values: "active" in lower case,
                    and "fortnightly" as a bare code in the middle of a sentence.
                    The frequency now uses the same words the set-up form offers
                    just below, so what the resident chose and what they are
                    shown afterwards are the same phrase. */}
                <Text style={[styles.status, d.status === 'active' ? styles.active : styles.inactive]}>{prettyStatus(d.status)}</Text>
              </View>
              <Text style={styles.dim}>{d.accountHolder} · {d.accountMasked} · {d.paymentPlan ? PLAN_LABEL[d.paymentPlan] : (FREQ.find((o) => o.value === d.frequency)?.label || prettyStatus(d.frequency))}</Text>
              {!!d.property && <Text style={styles.dim}>{d.property}</Text>}
              {d.arrangementStatus === 'pending' && (
                <Text style={styles.pending}>Awaiting confirmation — no payment will be taken until the council has checked these details.</Text>
              )}
              {d.arrangementStatus === 'active' && (
                <Text style={styles.dim}>Confirmed — payments are being taken on this schedule.</Text>
              )}
              {d.status === 'active' && <Button title="Cancel" variant="ghost" onPress={() => cancel(d.id)} style={styles.top2} />}
            </Card>
          ))}
        </View>
      )}

      <Text style={styles.head}>SET UP A NEW DIRECT DEBIT</Text>
      <Text style={styles.note}>Your account number is never stored in full — we keep only the last few digits to identify it.</Text>

      {/* How it pays. A radio group of three cards, each saying in a line what
          it does, because "Quarterly" alone does not say whether it is the
          council's instalments or an amount the resident picks. */}
      <View style={styles.bottom4}>
        <FieldLabel required>How would you like to pay</FieldLabel>
        <View accessibilityRole="radiogroup" accessibilityLabel="How would you like to pay">
          {PLANS.map((o) => {
            const on = f.plan === o.value;
            return (
              <Pressable key={o.value} accessibilityRole="radio" aria-checked={on} accessibilityLabel={`${o.label}. ${o.body}`}
                onPress={() => set({ plan: o.value })} style={[styles.plan, on && styles.planOn]}>
                <Ionicons name={on ? 'radio-button-on' : 'radio-button-off'} size={22} color={on ? colors.brand : colors.textDim} />
                <View style={styles.fill}>
                  <Text style={styles.planTitle}>{o.label}</Text>
                  <Text style={styles.planBody}>{o.body}</Text>
                </View>
              </Pressable>
            );
          })}
        </View>
      </View>

      {/* Which properties. Ticked, so one application can pay several; each is
          still its own account at the council with its own schedule. With
          exactly one it is simply shown. */}
      <View style={styles.bottom4}>
        <FieldLabel required>{props.length > 1 ? 'Which properties' : 'Property'}</FieldLabel>
        {props.length > 1 && <Text style={styles.note}>Tick each property this bank account should pay. You can tick more than one.</Text>}
        {props.map((o) => {
          const on = props.length === 1 || picked.includes(o.value);
          return (
            <View key={o.value} style={styles.propBox}>
              {props.length > 1 ? (
                <CheckRow label={o.label} value={on} onChange={(v) => setPicked((s) => v ? [...s, o.value] : s.filter((x) => x !== o.value))} />
              ) : (
                <Text style={styles.propOne}>{o.label}</Text>
              )}
              {on && o.levy > 0 && f.plan !== 'smoothing' && (
                <Text style={styles.dim}>
                  {f.plan === 'annual' ? `This year's rates: ${money(o.levy)}, in one payment.` : `About ${money(o.levy / 4)} a quarter, as on your notice.`}
                </Text>
              )}
              {/* The amount only for smoothing, as Gloria asked: the other two
                  take what the notice says. */}
              {on && f.plan === 'smoothing' && (
                <View style={styles.top2}>
                  <Field label="Amount each month" required value={amounts[o.value] || ''}
                    onChangeText={(v) => setAmounts((s) => ({ ...s, [o.value]: v }))} keyboardType="decimal-pad"
                    placeholder={o.levy > 0 ? (o.levy / 12).toFixed(2) : 'e.g. 120.00'} />
                  {o.levy > 0 && <Text style={styles.note}>This year's rates are {money(o.levy)}, which is about {money(o.levy / 12)} a month.</Text>}
                </View>
              )}
            </View>
          );
        })}
      </View>

      <Field label="Account holder" required value={f.accountHolder || ''} onChangeText={(v) => set({ accountHolder: v })} />
      <Field label="Bank / financial institution" value={f.bankName || ''} onChangeText={(v) => set({ bankName: v })} />
      {/* Required, and six digits. The BSB was optional and unchecked, so a mandate
          could be saved with none at all and only fail in a bank file weeks later. */}
      <Field label="BSB" required value={f.bsb || ''} onChangeText={(v) => set({ bsb: v })} keyboardType="number-pad" placeholder="000-000" />
      <Field label="Account number" required value={f.accountNumber || ''} onChangeText={(v) => set({ accountNumber: v })} keyboardType="number-pad" />
      <Text style={styles.note}>
        {f.plan === 'smoothing'
          ? 'This is what the council will take every month.'
          : f.plan === 'annual'
            ? 'The council will take the full year\'s rates on the first due date on your notice.'
            : 'The council will take each instalment on its due date, for the amount on your notice.'}
        {' '}You can cancel it at any time, and the council will check your bank details before the first payment is taken.
      </Text>
    </Screen>
  );
}

const useStyles = makeStyles(() => ({
  head: { ...(type.label as any), color: colors.brand, letterSpacing: 0.6, marginBottom: spacing(2) },
  note: { color: colors.textDim, fontSize: fs(12.5), marginBottom: spacing(3), lineHeight: 18 },
  dim: { color: colors.textDim, fontSize: fs(13), marginTop: 4 },
  pending: { color: colors.textDim, fontSize: fs(12.5), marginTop: 6, lineHeight: 17, fontStyle: 'italic' },
  status: { fontSize: fs(11), fontWeight: '700', textTransform: 'uppercase', paddingHorizontal: 8, paddingVertical: 2, borderRadius: radius.pill, overflow: 'hidden' },
  active: { backgroundColor: colors.successBg, color: colors.success },
  inactive: { backgroundColor: status.final.bg, color: colors.textDim },
  plan: { flexDirection: 'row', gap: spacing(3), alignItems: 'flex-start', borderWidth: 1, borderColor: colors.line, borderRadius: radius.sm, padding: spacing(3), marginTop: spacing(2), backgroundColor: colors.white, minHeight: 44 },
  planOn: { borderColor: colors.brand, backgroundColor: colors.brandDim },
  planTitle: { color: colors.text, fontSize: fs(15), fontWeight: '700' },
  planBody: { color: colors.textDim, fontSize: fs(13), lineHeight: 18, marginTop: 2 },
  propBox: { borderWidth: 1, borderColor: colors.line, borderRadius: radius.sm, padding: spacing(3), marginTop: spacing(2), backgroundColor: colors.white },
  propOne: { color: colors.text, fontSize: fs(15), fontWeight: '600' },
  /* moved from inline styles (Styling R3) */
  top3: { marginTop: spacing(3) },
  bottom4: { marginBottom: spacing(4) },
  bottom2: { marginBottom: spacing(2) },
  rowBetweenCentred: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  h3Ink: { ...type.h3, color: colors.text },
  top2: { marginTop: spacing(2) },
  fill: { flex: 1 },
}));
