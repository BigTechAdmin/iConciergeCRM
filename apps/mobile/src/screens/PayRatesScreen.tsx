import React, { useCallback, useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '../components/icons';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, spacing, tint, type, makeStyles, fs } from '../theme';
import { Screen } from '../components/Screen';
import { Banner, Button, Card, Loading } from '../components/ui';
import { ContactCouncilButton } from '../components/ContactLink';
import { StepUpPrompt, isStepUp, stepUpMessage } from '../components/StepUp';
import { useHostedCardEntry } from '../components/HostedCheckout';
import { FieldLabel, Select } from '../components/inputs';
import { portal } from '../api/portal';
import { money } from '../util/venue';
import type { RatesPaymentOptions, RatesReceipt } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import type { AppScreenProps } from '../navigation/types';

/**
 * Pay my rates.
 *
 * The rules this screen is built around:
 *
 *  - **You can only pay your own accounts.** The list comes from the server
 *    already scoped to the signed-in ratepayer, and the server re-checks
 *    ownership when the payment is made. Nothing here is trusted.
 *  - **Never more than is owed.** Overpaying is refused rather than quietly
 *    clamped — somebody who typed an extra digit should be told, not left to
 *    find a credit on their account months later.
 *  - **The card number never lands anywhere.** It goes to the gateway to be
 *    charged and the receipt keeps the card type and last four digits only.
 *  - **The council decides what is on offer.** Card, BPAY and the rest come from
 *    the council's own settings; a council with card payments switched off gets
 *    the other methods and no Pay button, rather than a form that fails at the
 *    end.
 *  - **The surcharge is shown before the card form, not after.** A fee that
 *    appears only on the receipt is a fee somebody did not agree to.
 */

/**
 * Has this expiry date already passed?
 *
 * A card is good until the LAST DAY of its expiry month, so the comparison is
 * month against month and not date against date. `yy` is the two-digit year the
 * form collects, read as 20yy, which is what is embossed on the card.
 *
 * Deliberately conservative about what it refuses: anything it cannot read as a
 * month and a year at all comes back false and is left to the format checks
 * beside it, so this can never be the thing that blocks a valid card.
 *
 * (The venue booking screen carries the same function for the same reason. The
 * shared card helpers live in util/venue.ts, which this change does not touch;
 * the two copies are one line each and are checked against the same rule.)
 */
function cardExpired(mm: string, yy: string): boolean {
  const month = Number(String(mm).trim());
  const year = Number(String(yy).trim());
  if (!Number.isInteger(month) || month < 1 || month > 12) return false;
  if (!Number.isInteger(year) || year < 0 || year > 99) return false;
  const now = new Date();
  const thisMonth = now.getFullYear() * 12 + now.getMonth();       // months since year 0
  const expiresAfter = (2000 + year) * 12 + (month - 1);
  return expiresAfter < thisMonth;
}
export function PayRatesScreen({ navigation, route }: AppScreenProps<'PayRates'>) {
  /* Which property Pay my rates was pressed from, if any (build 26). */
  const fromProperty = route?.params?.propertyId || null;
  const styles = useStyles();
  const { isModuleOn } = useAuth();
  const hosted = useHostedCardEntry();
  const [opts, setOpts] = useState<RatesPaymentOptions | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cardError, setCardError] = useState<string | null>(null);
  /* The server's own sentence when it wants the password again before a
     payment, or null. See components/StepUp.tsx: this refusal is a question,
     and the card details the ratepayer has typed stay exactly where they are
     while it is answered. */
  const [stepUp, setStepUp] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<RatesReceipt | null>(null);

  const [assessmentId, setAssessmentId] = useState<string | null>(null);
  const [payFull, setPayFull] = useState(true);
  const [amount, setAmount] = useState('');
  const [card, setCard] = useState({ number: '', mm: '', yy: '', cvv: '', holder: '' });
  // The resident's linked properties whose rates are not open to them yet, so
  // My Rates can name them as pending rather than saying nothing is linked.
  const [pendingProps, setPendingProps] = useState<any[]>([]);

  const load = useCallback(async () => {
    try {
      setError(null);
      const o = await portal.ratesPaymentOptions();
      setOpts(o);
      portal.properties().then((ps: any[]) => setPendingProps((ps || []).filter((p: any) => p.ratesAccess !== true))).catch(() => setPendingProps([]));
      /* THE PROPERTY THAT WAS PRESSED (build 26, 19 November: Pay my rates on a
         property opened on another property, the one with rates owing). When
         the screen is opened from a property, that property's own account is
         chosen. It can only ever be one of the ratepayer's own accounts, read
         from the server for the signed-in resident: the property id picks among
         them and grants nothing. Opened from anywhere else, the one account
         with a balance is chosen, as before. */
      const accounts = o.assessments || [];
      const owing = accounts.filter((a) => Number(a.balance) > 0);
      if (fromProperty) {
        const match = accounts.find((a) => a.propertyId === fromProperty);
        setAssessmentId(match ? match.id : null);
      } else if (owing.length === 1) setAssessmentId(owing[0].id);
    } catch (e: any) { setError(e?.message || 'Could not load your rates account.'); }
    finally { setLoading(false); }
  }, [fromProperty]);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  if (loading) return <Screen title="Pay my rates" scroll={false}><Loading label="Loading…" /></Screen>;

  const accounts = opts?.assessments || [];
  const owingAccounts = accounts.filter((a) => Number(a.balance) > 0);
  const chosen = accounts.find((a) => a.id === assessmentId) || null;
  const owing = Number(chosen?.balance || 0);
  /* THE PROPERTY PRESSED IS PAID UP (build 30, 21 November). Opened from a
     property with nothing owing, the screen chose that property's account but
     still listed only the accounts WITH a balance, so it showed another
     property's balance above a form charging $0.00. Now the property pressed
     is shown first, said to be paid up, with no card form, and any other
     account that is owing is offered beneath it to pay instead. */
  const chosenPaidUp = !!chosen && owing <= 0.005;
  const notLinked = !!fromProperty && !!opts && !chosen && accounts.length > 0 && !accounts.some((a) => a.propertyId === fromProperty);
  const partAmount = Number(String(amount).replace(/[^0-9.]/g, '')) || 0;
  const payAmount = payFull ? owing : partAmount;
  const pct = Number(opts?.cardSurchargePct || 0);
  const surcharge = pct > 0 && payAmount > 0 ? Math.round(payAmount * pct) / 100 : 0;
  const charged = Math.round((payAmount + surcharge) * 100) / 100;

  // Is there anything at all under the "OTHER WAYS TO PAY" heading? One term per
  // card in that section, in the same order they are rendered, so a card added
  // or removed below is a visible one-line change here too.
  const hasOtherWays = !!opts?.bpay?.billerCode
    || !!(opts?.otherMethods?.directDebit && accounts.length > 0)
    || !!opts?.otherMethods?.eft
    || !!opts?.otherMethods?.centrepay
    || !!opts?.otherMethods?.auspost
    || !!opts?.instalments
    || accounts.length > 0;   // the hardship card and the payment-history button

  const cardType = (num: string): string => {
    const n = num.replace(/\D/g, '');
    if (/^4/.test(n)) return 'Visa';
    if (/^(5[1-5]|2[2-7])/.test(n)) return 'Mastercard';
    if (/^3[47]/.test(n)) return 'Amex';
    if (/^3(0[0-5]|[68])/.test(n)) return 'Diners';
    return '';
  };

  const pay = async () => {
    setCardError(null); setError(null);
    if (!assessmentId) { setCardError('Choose which account you are paying.'); return; }
    if (!(payAmount > 0)) { setCardError('Enter an amount to pay.'); return; }
    // Checked here as well as on the server so the person is told before their
    // card is touched, not after the bank has already declined or approved it.
    if (payAmount > owing + 0.005) { setCardError(`That is more than the ${money(owing)} outstanding on this account.`); return; }
    const digits = card.number.replace(/\D/g, '');
    if (!hosted) {
      if (digits.length < 12) { setCardError('Enter a valid card number.'); return; }
      if (!/^\d{1,2}$/.test(card.mm.trim()) || Number(card.mm) < 1 || Number(card.mm) > 12) { setCardError('Enter a valid expiry month (01–12).'); return; }
      if (!/^\d{2}$/.test(card.yy.trim())) { setCardError('Enter the expiry year (YY).'); return; }
      // An expiry already in the past, checked HERE for the same reason the amount
      // and the balance are: the person should be told before their card is
      // touched, not after. It only ever checked that the year was two digits, so
      // a mistyped year, or a card that genuinely ran out last month, went to the
      // gateway and came back as a bare decline the ratepayer then had to
      // interpret, with nothing pointing at the field that caused it.
      if (cardExpired(card.mm, card.yy)) { setCardError('That expiry date has passed. Check the month and year, or use another card.'); return; }
      if (!/^\d{3,4}$/.test(card.cvv.trim())) { setCardError('Enter the 3–4 digit card security number (CVN).'); return; }
    }
    setBusy(true);
    try {
      const r = await portal.payRates({
        assessmentId,
        amount: payAmount,
        ...(hosted ? { hosted: true } : {
          cardNumber: digits,
          cvn: card.cvv.trim(),
          expiryMonth: card.mm.trim(),
          expiryYear: card.yy.trim(),
          cardHolder: card.holder.trim() || undefined,
        }),
      });
      setCard({ number: '', mm: '', yy: '', cvv: '', holder: '' });
      setAmount(''); setPayFull(true);
      setReceipt(r);
      load();
    } catch (e: any) {
      if (isStepUp(e)) { setStepUp(stepUpMessage(e)); return; }
      setCardError(e?.message || 'Your card was declined. Please check the details and try again.');
    }
    finally { setBusy(false); }
  };

  // ---- After a successful payment: the receipt, and nothing else -------------
  if (receipt) {
    return (
      <Screen title="Payment received"
        footer={<Button title="Done" onPress={() => { setReceipt(null); navigation.goBack(); }} />}>
        <View style={styles.tickWrap}>
          <View style={styles.tick}><Ionicons name="checkmark" size={30} color={colors.onBrand} /></View>
          <Text style={styles.thanks}>Thank you — your payment has gone through.</Text>
        </View>
        <Card>
          <Row label="Receipt number" value={receipt.receiptNumber} strong />
          <Row label="Rates account" value={receipt.assessmentNumber || '—'} />
          {!!receipt.address && <Row label="Property" value={receipt.address} />}
          <View style={styles.rule} />
          <Row label="Paid off your rates" value={money(receipt.amount)} strong />
          {!!receipt.surcharge && Number(receipt.surcharge) > 0 && (
            <Row label="Card surcharge" value={money(receipt.surcharge)} />
          )}
          <Row label="Charged to your card" value={money(receipt.charged ?? receipt.amount)} strong />
          <View style={styles.rule} />
          <Row label="Card" value={`${receipt.cardType || 'Card'} ····${receipt.cardLast4 || ''}`} />
          <Row label="Balance now" value={money(receipt.balanceAfter)} strong />
        </Card>
        <Text style={styles.fine}>
          Keep your receipt number. This payment is on your rates account straight away, and you can see it
          any time under Payment history.
        </Text>
        <Button title="View payment history" variant="ghost" onPress={() => navigation.navigate('RatesHistory')} style={styles.top4} />
      </Screen>
    );
  }

  return (
    <Screen footerNote={<Banner kind="error">{error}</Banner>} title="Pay my rates"
      // The Pay button only appears once there is an account chosen and an amount
      // it could actually charge. It used to show for anybody with something owing,
      // which meant a ratepayer with two accounts and neither selected saw
      // "Pay $0.00", tapped it, and nothing happened at all — the error it set was
      // rendered inside a block that only exists once an account IS chosen.
      footer={opts?.canPayByCard && !!chosen && !chosenPaidUp
        ? <Button title={busy ? 'Processing…' : `Pay ${money(charged)}`} busy={busy} onPress={pay} />
        : undefined}>

      {/* Only when there genuinely is no account. `accounts` is also empty when
          the LOAD FAILED, and this used to tell somebody who owns three
          properties that the council can't see any of them — a frightening
          thing to read, and untrue. With an error the banner above already says
          what actually happened. */}
      {accounts.length === 0 && !error && pendingProps.length === 0 && (
        <Banner kind="info">
          We can’t see a rates account linked to you yet. Add your property under My Properties, or contact the
          council and they’ll link it for you.
        </Banner>
      )}
      {/* A property the resident HAS linked, whose rates are not open to them
          yet (the November testing list). It is named here, marked pending,
          with what to do next, instead of My Rates saying nothing is linked
          while My Properties shows the address. */}
      {!error && pendingProps.map((p: any) => {
        const owner = ['owner', 'agent', 'executor', 'power_of_attorney'].includes(String(p.role || ''));
        return (
          <Card key={p.propertyId} style={styles.top3}>
            <View style={styles.rowCentredBetween}>
              <Text style={[styles.acctName, styles.fill]}>{p.address}</Text>
              <View style={styles.orangeBgRoundedInset}>
                <Text style={styles.orangeSizedBold}>{p.role && !owner ? 'OWNERS ONLY' : 'PENDING'}</Text>
              </View>
            </View>
            <Text style={styles.acctNum}>
              {/* A renter or occupier is told so first (crm-2026-11-06a): their
                  link can come from the council's own register, and it used to
                  be read as "the council is checking", which it never will. */}
              {p.role && !owner
                ? 'Rates are shown to the owner of a property, so they do not appear for renters or occupiers.'
                : p.ratesStatus === 'pending' || p.linkSource !== 'self'
                  ? 'The council is checking this property. Its rates account will appear here once it is confirmed.'
                  : 'To see and pay the rates, confirm your rates notice for this property under My Properties.'}
            </Text>
            {(owner || !p.role) && p.ratesStatus !== 'pending' && p.linkSource === 'self' && (
              <Button title="Go to My Properties" variant="ghost" onPress={() => navigation.navigate('Properties')} style={styles.top2} />
            )}
          </Card>
        );
      })}

      {accounts.length > 0 && owingAccounts.length === 0 && (
        <>
          <Banner kind="success">Your rates are paid up to date — there’s nothing outstanding. Thank you.</Banner>
          {accounts.map((a) => (
            <Card key={a.id} style={styles.top3}>
              <Text style={styles.acctName}>{a.property || a.assessmentNumber}</Text>
              <Text style={styles.acctNum}>Account {a.assessmentNumber}</Text>
              <Row label="Balance" value={money(a.balance)} strong />
            </Card>
          ))}
        </>
      )}

      {/* The property pressed has no rates account linked to this resident. */}
      {notLinked && (
        <Banner kind="info">The property you pressed doesn’t have a rates account linked to you yet, so it can’t be paid here. Your rates accounts are below.</Banner>
      )}

      {chosenPaidUp && owingAccounts.length > 0 && (
        <>
          <Text style={styles.head}>THIS PROPERTY</Text>
          <Card style={[styles.acct, styles.acctOn] as any}>
            <View style={styles.boxRow}>
              <View style={styles.fill}>
                <Text style={styles.acctName}>{chosen!.property || chosen!.assessmentNumber}</Text>
                <Text style={styles.acctNum}>Account {chosen!.assessmentNumber}</Text>
              </View>
              <Text style={styles.acctBal}>{money(chosen!.balance)}</Text>
            </View>
          </Card>
          <Banner kind="success">The rates for {chosen!.property || 'this property'} are paid up to date. There’s nothing to pay on it.</Banner>
          <Text style={styles.head}>{owingAccounts.length === 1 ? 'YOUR OTHER ACCOUNT WITH RATES OWING' : 'YOUR OTHER ACCOUNTS WITH RATES OWING'}</Text>
          {owingAccounts.map((a) => (
            <Card key={a.id} style={styles.acct}>
              <View style={styles.boxRow}>
                <View style={styles.fill}>
                  <Text style={styles.acctName}>{a.property || a.assessmentNumber}</Text>
                  <Text style={styles.acctNum}>Account {a.assessmentNumber}</Text>
                </View>
                <Text style={styles.acctBal}>{money(a.balance)}</Text>
              </View>
              <Button title="Pay this account instead" variant="ghost" onPress={() => setAssessmentId(a.id)} style={styles.top2} />
            </Card>
          ))}
        </>
      )}

      {owingAccounts.length > 0 && !chosenPaidUp && (
        <>
          <Text style={styles.head}>WHAT YOU OWE</Text>
          {/* The server totals every account and the screen never showed it, so
              somebody with three properties had to add their own balances up to
              answer the one question they opened this screen with. Shown only
              when there is more than one, because with a single account the
              total IS the balance printed on the card below. */}
          {owingAccounts.length > 1 && Number(opts?.totalOwing || 0) > 0 && (
            <View style={styles.total}>
              <Row label={`Across your ${accounts.length} rates accounts`} value={money(opts?.totalOwing)} strong />
            </View>
          )}
          {owingAccounts.map((a) => {
            const on = a.id === assessmentId;
            return (
              <Card key={a.id} style={[styles.acct, on && styles.acctOn] as any}>
                <View style={styles.boxRow}>
                  <View style={styles.fill}>
                    <Text style={styles.acctName}>{a.property || a.assessmentNumber}</Text>
                    <Text style={styles.acctNum}>Account {a.assessmentNumber}</Text>
                  </View>
                  <Text style={styles.acctBal}>{money(a.balance)}</Text>
                </View>
                {owingAccounts.length > 1 && (
                  <Button
                    title={on ? 'Selected' : 'Pay this account'}
                    variant={on ? 'primary' : 'ghost'}
                    onPress={() => setAssessmentId(a.id)}
                    style={styles.top2}
                  />
                )}
              </Card>
            );
          })}

          {!!chosen && opts?.canPayByCard && (
            <>
              <Text style={styles.head}>HOW MUCH</Text>
              <View style={styles.bottom3}>
                <FieldLabel>Amount</FieldLabel>
                <Select
                  value={payFull ? 'full' : 'part'}
                  options={[
                    { value: 'full', label: `Pay the full balance — ${money(owing)}` },
                    { value: 'part', label: 'Pay part of it' },
                  ]}
                  onChange={(v) => setPayFull(v !== 'part')}
                />
              </View>
              {!payFull && (
                <View style={styles.bottom3}>
                  <FieldLabel>How much would you like to pay?</FieldLabel>
                  {/* A FieldLabel renders a <Text>, which is a <div> on the web
                      build, and nothing ties it to the box below, so the whole
                      payment form announced as unnamed edit boxes (WCAG 4.1.2,
                      3.3.2). Each name is the caption a sighted resident reads,
                      word for word. */}
                  <TextInput
                    accessibilityLabel="How much would you like to pay?"
                    value={amount}
                    onChangeText={setAmount}
                    keyboardType="decimal-pad"
                    placeholder="e.g. 250.00"
                    placeholderTextColor={colors.textDim}
                    style={styles.input}
                  />
                  <Text style={styles.hint}>Any amount up to the {money(owing)} outstanding.</Text>
                </View>
              )}

              <View style={styles.total}>
                <Row label="Off your rates" value={money(payAmount)} />
                {pct > 0 && <Row label={`Card surcharge (${pct}%)`} value={money(surcharge)} />}
                <View style={styles.rule} />
                <Row label="Total charged to your card" value={money(charged)} strong />
              </View>

              {hosted ? (
                <Text style={styles.secure}>
                  <Ionicons name="lock-closed" size={11} color={colors.textDim} />{' '}
                  Your card is entered on the bank's own secure page, which opens when you pay. Your card details are never sent to the council.
                </Text>
              ) : (
                <>
                  <Text style={styles.head}>CARD DETAILS</Text>
                  <View style={styles.brands}>
                    {['VISA', 'MC', 'AMEX', 'Diners'].map((brand) => {
                      const want = brand === 'MC' ? 'Mastercard' : brand === 'VISA' ? 'Visa' : brand === 'AMEX' ? 'Amex' : 'Diners';
                      const active = cardType(card.number) === want;
                      return <View key={brand} style={[styles.brand, active && styles.brandOn]}><Text style={[styles.brandText, active && styles.onBrand]}>{brand}</Text></View>;
                    })}
                  </View>

                  {/* ---- Why these say cc-*, and not just "on" -------------------
                      Every card box here declared autoComplete="on", which tells a
                      browser only that autofill is allowed and nothing about what to
                      put in the box, so it filled none of them. The resident this
                      costs is the one for whom retyping a sixteen-digit number from
                      a card held in the other hand IS the hard part of paying
                      (WCAG 1.3.5 Identify Input Purpose, AA). These are the tokens
                      the specification names for a payment card, and they are what a
                      browser, a password manager and a form-filling assistant look
                      for. */}
                  <FieldLabel>Card holder name</FieldLabel>
                  <TextInput accessibilityLabel="Card holder name" autoComplete="cc-name" value={card.holder} onChangeText={(v) => setCard((c) => ({ ...c, holder: v }))} placeholder="Name on card" placeholderTextColor={colors.textDim} style={styles.input} />
                  <View style={styles.spacer3} />
                  <FieldLabel>Card number</FieldLabel>
                  <TextInput accessibilityLabel="Card number" autoComplete="cc-number" value={card.number} onChangeText={(v) => setCard((c) => ({ ...c, number: v }))} placeholder="•••• •••• •••• ••••" placeholderTextColor={colors.textDim} keyboardType="number-pad" style={styles.input} />
                  <View style={styles.splitRow}>
                    <View style={styles.thirdCell}>
                      <FieldLabel>Expiry MM</FieldLabel>
                      <TextInput accessibilityLabel="Expiry MM" autoComplete="cc-exp-month" value={card.mm} onChangeText={(v) => setCard((c) => ({ ...c, mm: v.replace(/\D/g, '').slice(0, 2) }))} placeholder="MM" placeholderTextColor={colors.textDim} keyboardType="number-pad" style={[styles.input, styles.inputCentre]} />
                    </View>
                    <View style={styles.thirdCell}>
                      <FieldLabel>Expiry YY</FieldLabel>
                      <TextInput accessibilityLabel="Expiry YY" autoComplete="cc-exp-year" value={card.yy} onChangeText={(v) => setCard((c) => ({ ...c, yy: v.replace(/\D/g, '').slice(0, 2) }))} placeholder="YY" placeholderTextColor={colors.textDim} keyboardType="number-pad" style={[styles.input, styles.inputCentre]} />
                    </View>
                    <View style={styles.thirdCellLast}>
                      <FieldLabel>CVN</FieldLabel>
                      <TextInput accessibilityLabel="CVN" autoComplete="cc-csc" value={card.cvv} onChangeText={(v) => setCard((c) => ({ ...c, cvv: v.replace(/\D/g, '').slice(0, 4) }))} placeholder="•••" placeholderTextColor={colors.textDim} keyboardType="number-pad" secureTextEntry style={[styles.input, styles.inputCentre]} />
                    </View>
                  </View>

                  <Text style={styles.secure}>
                    <Ionicons name="lock-closed" size={11} color={colors.textDim} />{' '}
                    Processed securely through the council’s payment gateway. Your full card number is never stored —
                    only the card type and last 4 digits are kept on the receipt.
                  </Text>
                </>
              )}
            </>
          )}

          {/* Two or more accounts and none picked yet: say so where the Pay button
              would otherwise be, rather than leaving the screen looking finished. */}
          {!chosen && owingAccounts.length > 1 && (
            <Banner kind="info">Choose which account you’d like to pay.</Banner>
          )}

          {!!chosen && !opts?.canPayByCard && (
            <Banner kind="info">Card payments aren’t available online at this council. You can still pay using the options below.</Banner>
          )}

          {/* Outside the card form on purpose. "Choose which account you are
              paying" is raised before an account exists to draw a form for, and
              inside that block it was set and never shown. */}
          {/* A Banner, and rendered unconditionally. This was a plain View created at
            the same moment as the text inside it, so it was not a live region and
            nothing was announced: a blind ratepayer pressed Pay, heard nothing,
            and had no way to know the card had been declined. It is the only error
            channel on the payment form. */}
        <Banner kind="error">{cardError}</Banner>
        {stepUp && (
          <StepUpPrompt
            reason={stepUp}
            onDone={() => { setStepUp(null); void pay(); }}
            onCancel={() => setStepUp(null)}
          />
        )}
        </>
      )}

      {/* The ways to pay that don't go through this app. Shown even when card
          payment works — plenty of people would rather use BPAY, and a screen
          that hides the alternatives just sends them to the phone.

          The heading is gated on there actually being something under it. Every
          card below is conditional, and when the rates load FAILS `opts` is null
          and `accounts` is empty, so all of them vanish at once and the screen
          ended on an error banner followed by a section title with nothing in
          it. An empty heading is a promise of content, so it reads as the rest
          of the page having failed to draw, on top of the failure the banner is
          already reporting. */}
      {hasOtherWays && <Text style={styles.head}>OTHER WAYS TO PAY</Text>}
      {!!opts?.bpay?.billerCode && (
        <Card style={styles.bottom2}>
          <Text style={styles.otherTitle}>BPAY</Text>
          <Row label="Biller code" value={opts.bpay.billerCode} />
          <Row label="Your reference" value={chosen?.assessmentNumber || accounts[0]?.assessmentNumber || 'Your account number'} />
          <Text style={styles.hint}>From your own bank’s app or internet banking.</Text>
        </Card>
      )}
      {/* Direct debit and hardship both act on a rates ACCOUNT, and the server
          refuses either without one. Offering them to somebody with no account
          linked is offering a door that is locked from the other side, so they
          appear once there is something for them to work on. */}
      {opts?.otherMethods?.directDebit && accounts.length > 0 && (
        <Card style={styles.bottom2}>
          <Text style={styles.otherTitle}>Direct debit</Text>
          <Text style={styles.hint}>Pay automatically: the whole year at once, each quarterly instalment on its due date, or a set amount every month (rates smoothing).</Text>
          <Button title="Set up a direct debit" variant="ghost" onPress={() => navigation.navigate('DirectDebit')} style={styles.top2} />
        </Card>
      )}
      {/* EFT and Centrepay are two of the four methods the council configures,
          and this screen used to render neither — so a council that offers bank
          transfer, or Centrepay for people on a Centrelink payment, advertised
          it everywhere except in its own app. Neither carries account details
          in the API (they're on the rates notice), so each card says what it is
          and where the numbers are, rather than inventing a BSB. */}
      {opts?.otherMethods?.eft && (
        <Card style={styles.bottom2}>
          <Text style={styles.otherTitle}>Bank transfer (EFT)</Text>
          <Text style={styles.hint}>
            Pay straight from your bank account. The council’s account details and the reference to quote are printed on
            your rates notice — quote your account number {chosen?.assessmentNumber || accounts[0]?.assessmentNumber || ''} so it lands on the right account.
          </Text>
        </Card>
      )}
      {opts?.otherMethods?.centrepay && (
        <Card style={styles.bottom2}>
          <Text style={styles.otherTitle}>Centrepay</Text>
          <Text style={styles.hint}>
            If you receive a Centrelink payment you can have a small amount put towards your rates each fortnight, before
            the rest reaches you. Set it up through your Centrelink online account or myGov, or ask the council and
            they’ll help you start it.
          </Text>
        </Card>
      )}
      {opts?.otherMethods?.auspost && (
        <Card style={styles.bottom2}>
          <Text style={styles.otherTitle}>In person</Text>
          <Text style={styles.hint}>At any Australia Post outlet, or at the council’s customer service counter — take your rates notice with you.</Text>
        </Card>
      )}

      {/* The council's instalment arrangement, in the council's own words. It
          has always been returned and was never shown — and "can I pay this in
          four goes instead of one" is the second question people ask after
          "how much". */}
      {!!opts?.instalments && (
        <Card style={styles.bottom2}>
          <Text style={styles.otherTitle}>Paying by instalments</Text>
          <Text style={styles.hint}>{opts.instalments}</Text>
        </Card>
      )}

      {accounts.length > 0 && (
        <Card style={styles.bottom2}>
          <Text style={styles.otherTitle}>Struggling to pay?</Text>
          <Text style={styles.hint}>
            If money is tight, the council would rather hear from you than send a reminder. You can ask for more
            time, an instalment arrangement, or relief from interest.
          </Text>
          <Button title="Apply for hardship assistance" variant="ghost" onPress={() => navigation.navigate('Hardship')} style={styles.top2} />
        </Card>
      )}

      {accounts.length > 0 && (
        <Button title="Payment history" variant="ghost" onPress={() => navigation.navigate('RatesHistory')} style={styles.top2} />
      )}
      {/* Adding a property lives in My Properties, and a council can switch that
          module off. Offered anyway, this sent the resident to a screen the
          council had hidden — so it goes with its module. The message above
          already names the other way in: contact the council and they'll link
          it for you. */}
      {accounts.length === 0 && !error && isModuleOn('properties') && (
        <Button title="Add a property" variant="ghost" onPress={() => navigation.navigate('AddProperty')} style={styles.top2} />
      )}
      {/* "Contact the council and they'll link it for you" is the other way in
          named above, and it is the ONLY way in where My Properties is switched
          off. It needs to be a button and not a sentence. */}
      {accounts.length === 0 && !error && <ContactCouncilButton />}
    </Screen>
  );
}

function Row({ label, value, strong }: { label: string; value: any; strong?: boolean }) {
  const styles = useStyles();
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={[styles.rowValue, strong && styles.rowValueStrong]}>{value ?? '—'}</Text>
    </View>
  );
}

const useStyles = makeStyles(() => ({
  head: { ...(type.label as any), color: colors.brand, letterSpacing: 0.6, marginTop: spacing(4), marginBottom: spacing(2) },
  acct: { marginBottom: spacing(2) },
  acctOn: { borderColor: colors.brand, borderWidth: 1.5 },
  acctName: { ...(type.h3 as any), color: colors.text },
  acctNum: { color: colors.textDim, fontSize: fs(12.5), marginTop: 2 },
  acctBal: { ...(type.h3 as any), color: colors.text, marginLeft: spacing(3) },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', paddingVertical: 5 },
  rowLabel: { color: colors.textDim, fontSize: fs(13), flex: 1, paddingRight: spacing(3) },
  rowValue: { color: colors.text, fontSize: fs(13.5), textAlign: 'right', flexShrink: 1 },
  rowValueStrong: { fontWeight: '700', fontSize: fs(15) },
  rule: { height: 1, backgroundColor: colors.line, marginVertical: spacing(2) },
  total: { backgroundColor: colors.bg, borderRadius: radius.md, padding: spacing(3), marginTop: spacing(2) },
  /* 44 HIGH. These five boxes — name, card number, expiry month, expiry year
     and the security code — measured 41 in the shipped bundle, and three of them
     are 123 wide as well. This is the one screen in the resident app where a
     mis-tap costs money, typed on a phone, often by somebody who is not
     confident doing it at all. The card form is the last place to be three
     pixels short. */
  input: {
    borderWidth: 1, borderColor: colors.line, borderRadius: radius.md,
    paddingHorizontal: 12, paddingVertical: 11, minHeight: 44, fontSize: fs(15), color: colors.text, backgroundColor: colors.white,
  },
  hint: { color: colors.textDim, fontSize: fs(12.5), marginTop: 6, lineHeight: 18 },
  splitRow: { flexDirection: 'row', marginTop: spacing(3) },
  thirdCell: { flex: 1, marginRight: 10 },
  thirdCellLast: { flex: 1 },
  // Wraps, or the fourth brand falls off the edge at 200% zoom (WCAG 1.4.4).
  brands: { flexDirection: 'row', flexWrap: 'wrap', rowGap: 8, marginBottom: spacing(3) },
  brand: { borderWidth: 1, borderColor: colors.line, borderRadius: radius.sm, paddingHorizontal: 10, paddingVertical: 5, marginRight: 8 },
  brandOn: { backgroundColor: colors.brand, borderColor: colors.brand },
  brandText: { fontSize: fs(11), fontWeight: '700', color: colors.textDim },
  secure: { color: colors.textDim, fontSize: fs(11.5), lineHeight: 17, marginTop: spacing(3) },
  errBox: { backgroundColor: colors.dangerBg, borderRadius: radius.md, padding: spacing(3), marginTop: spacing(3) },
  errText: { color: colors.danger, fontSize: fs(13), lineHeight: 19 },
  otherTitle: { ...(type.h3 as any), color: colors.text, marginBottom: 4 },
  tickWrap: { alignItems: 'center', marginBottom: spacing(4) },
  tick: { width: 54, height: 54, borderRadius: 27, backgroundColor: colors.success, alignItems: 'center', justifyContent: 'center' },
  thanks: { ...(type.h3 as any), color: colors.text, marginTop: spacing(3), textAlign: 'center' },
  fine: { color: colors.textDim, fontSize: fs(12.5), lineHeight: 18, marginTop: spacing(4) },
  /* moved from inline styles (Styling R3) */
  top4: { marginTop: spacing(4) },
  top3: { marginTop: spacing(3) },
  rowCentredBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  fill: { flex: 1 },
  orangeBgRoundedInset: { backgroundColor: tint.orange.bg, borderRadius: radius.pill, paddingHorizontal: 8, paddingVertical: 2 },
  orangeSizedBold: { color: tint.orange.fg, fontSize: fs(11), fontWeight: '700' },
  top2: { marginTop: spacing(2) },
  boxRow: { flexDirection: 'row', alignItems: 'flex-start' },
  bottom3: { marginBottom: spacing(3) },
  onBrand: { color: colors.onBrand },
  spacer3: { height: spacing(3) },
  inputCentre: { textAlign: 'center' },
  bottom2: { marginBottom: spacing(2) },
}));
