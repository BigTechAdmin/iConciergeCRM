import React, { useCallback, useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '../components/icons';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, spacing, type, makeStyles, fs } from '../theme';
import { Screen } from '../components/Screen';
import { Banner, Button, Card, Loading } from '../components/ui';
import { FieldLabel } from '../components/inputs';
import { useHostedCardEntry } from '../components/HostedCheckout';
import { portal } from '../api/portal';
import { money } from '../util/format';
import type { DevelopmentApplicationFees, DevelopmentApplicationReceipt } from '../api/types';
import type { AppScreenProps } from '../navigation/types';

/**
 * Pay a development application fee.
 *
 * A council's planning fees are the largest single amount most residents ever
 * pay it, and until now the only way to pay one was to ring the counter: the
 * planning module had no card path at all, for staff or for anybody else. This
 * screen is deliberately the one the ratepayer and the permit applicant already
 * know — what you owe, what the card costs, the card form, and a button carrying
 * the exact figure that will leave their account.
 *
 * The rules:
 *
 *  - **You can only pay your own application.** The amount comes from the server
 *    already scoped to the signed-in applicant, owner or recorded party, and the
 *    server re-checks that before it charges anything. An id is never enough.
 *  - **The card number never lands anywhere.** It goes to the gateway to be
 *    charged, and the receipt keeps the card type and last four digits only.
 *  - **The surcharge is shown before the card form, not after.** A fee that
 *    appears only on the receipt is a fee nobody agreed to.
 *  - **A planning fee is paid in full.** Rates take any amount up to the
 *    balance, because part of a rates bill is still worth paying. Part of an
 *    application fee buys the applicant nothing, because the assessment does not
 *    start until the fee is paid, so there is no amount box here: the figure is
 *    the figure, and the server refuses anything else.
 *
 * One thing this screen says that the permit one does not: paying the fee does
 * not lodge anything and does not approve anything. The application was lodged
 * on the NSW Planning Portal and will be determined by the council on its own
 * timetable.
 */

/**
 * Has this expiry date already passed?
 *
 * A card is good until the LAST DAY of its expiry month, so the comparison is
 * month against month and not date against date. `yy` is the two-digit year the
 * form collects, read as 20yy, which is what is embossed on the card.
 *
 * Conservative about what it refuses on purpose: anything it cannot read as a
 * month and a year comes back false and is left to the format checks beside it,
 * so this can never be the thing that blocks a valid card. (The rates and venue
 * screens each carry the same one-line function against the same rule.)
 */
function cardExpired(mm: string, yy: string): boolean {
  const month = Number(String(mm).trim());
  const year = Number(String(yy).trim());
  if (!Number.isInteger(month) || month < 1 || month > 12) return false;
  if (!Number.isInteger(year) || year < 0 || year > 99) return false;
  const now = new Date();
  const thisMonth = now.getFullYear() * 12 + now.getMonth();
  const expiresAfter = (2000 + year) * 12 + (month - 1);
  return expiresAfter < thisMonth;
}

const cardType = (num: string): string => {
  const n = num.replace(/\D/g, '');
  if (/^4/.test(n)) return 'Visa';
  if (/^(5[1-5]|2[2-7])/.test(n)) return 'Mastercard';
  if (/^3[47]/.test(n)) return 'Amex';
  if (/^3(0[0-5]|[68])/.test(n)) return 'Diners';
  return '';
};

export function PayDevelopmentFeeScreen({ navigation, route }: AppScreenProps<'PayDevelopmentFee'>) {
  const styles = useStyles();
  const { id, reference } = route.params;
  const hosted = useHostedCardEntry();
  const [fin, setFin] = useState<DevelopmentApplicationFees | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cardError, setCardError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<DevelopmentApplicationReceipt | null>(null);
  const [card, setCard] = useState({ number: '', mm: '', yy: '', cvv: '', holder: '' });

  const load = useCallback(async () => {
    try { setError(null); setFin(await portal.developmentApplicationFees(id)); }
    catch (e: any) { setError(e?.message || 'Could not load the fees on this application.'); }
    finally { setLoading(false); }
  }, [id]);
  // On focus, like every other detail screen: an officer may have receipted this
  // fee at the counter while the resident sat on the screen, and the honest
  // answer then is "nothing left to pay" rather than a live card form.
  useFocusEffect(useCallback(() => { load(); }, [load]));

  const owing = Number(fin?.outstanding || 0);
  const pct = Number(fin?.cardSurchargePct || 0);
  const surcharge = Number(fin?.surcharge || 0);
  const charged = Number(fin?.totalToCharge || owing);

  const pay = async () => {
    setCardError(null); setError(null);
    if (!(owing > 0)) { setCardError('There is nothing to pay on this application.'); return; }
    // Every one of these is checked on the server too. They are checked HERE so
    // the person is told before their card is touched, rather than after the
    // bank has declined it and left them guessing which box was wrong.
    const digits = card.number.replace(/\D/g, '');
    if (!hosted) {
      if (digits.length < 12) { setCardError('Enter a valid card number.'); return; }
      if (!/^\d{1,2}$/.test(card.mm.trim()) || Number(card.mm) < 1 || Number(card.mm) > 12) { setCardError('Enter a valid expiry month (01–12).'); return; }
      if (!/^\d{2}$/.test(card.yy.trim())) { setCardError('Enter the expiry year (YY).'); return; }
      if (cardExpired(card.mm, card.yy)) { setCardError('That expiry date has passed. Check the month and year, or use another card.'); return; }
      if (!/^\d{3,4}$/.test(card.cvv.trim())) { setCardError('Enter the 3–4 digit card security number (CVN).'); return; }
    }
    setBusy(true);
    try {
      const r = await portal.payDevelopmentApplication(id, {
        amount: owing,
        ...(hosted ? { hosted: true } : {
          cardNumber: digits,
          cvn: card.cvv.trim(),
          expiryMonth: card.mm.trim(),
          expiryYear: card.yy.trim(),
          cardHolder: card.holder.trim() || undefined,
        }),
      });
      setCard({ number: '', mm: '', yy: '', cvv: '', holder: '' });
      setReceipt(r);
      load();
    } catch (e: any) { setCardError(e?.message || 'Your card was declined. Please check the details and try again.'); }
    finally { setBusy(false); }
  };

  if (loading) return <Screen title="Pay application fee" scroll={false}><Loading label="Loading…" /></Screen>;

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
          <Row label="Receipt number" value={receipt.councilReceipt} strong />
          <Row label="Application" value={receipt.applicationNumber} />
          <View style={styles.rule} />
          <Row label={receipt.feesPaid > 1 ? `Application fees paid (${receipt.feesPaid})` : 'Application fee paid'} value={money(receipt.amount)} strong />
          {Number(receipt.surcharge) > 0 && <Row label="Card surcharge" value={money(receipt.surcharge)} />}
          <Row label="Charged to your card" value={money(receipt.charged ?? receipt.amount)} strong />
          <View style={styles.rule} />
          <Row label="Card" value={`${receipt.cardType || 'Card'} ····${receipt.cardLast4 || ''}`} />
        </Card>
        <Text style={styles.fine}>
          Keep your receipt number. The fee is marked paid on your application straight away and the council can see
          the payment immediately. Paying does not lodge anything and does not approve anything: your application was
          lodged on the NSW Planning Portal, and the council determines it on its own timetable.
        </Text>
      </Screen>
    );
  }

  return (
    <Screen title={`Pay application fee${reference ? ` · ${reference}` : ''}`}
      footer={fin?.canPay && owing > 0
        ? <Button title={busy ? 'Processing…' : `Pay ${money(charged)}`} busy={busy} onPress={pay} />
        : undefined}>
      <Banner kind="error">{error}</Banner>

      {/* Nothing owing is a good outcome and is said as one. It is also the state
          a resident reaches by paying on another device, or by the council
          receipting at the counter a minute ago, so it has to read as settled
          rather than as a screen that failed to load. */}
      {!error && fin && owing <= 0 && (
        <Banner kind="success">
          There is nothing left to pay on this application — the fees have been receipted. Thank you.
        </Banner>
      )}

      {!error && fin && owing > 0 && !fin.canPay && (
        <Banner kind="info">
          This application’s fees can’t be paid in the app at the moment. Please contact the council and they will
          take the payment for you.
        </Banner>
      )}

      {!!fin && owing > 0 && (
        <>
          <Text style={styles.head}>WHAT YOU OWE</Text>
          <Card>
            {(fin.fees || []).filter((f) => !f.isPaid).map((f, i) => (
              <Row key={i} label={f.description} value={money(f.amount)} />
            ))}
            {/* The fees already receipted, shown rather than hidden: somebody
                looking at a part-paid application needs to see that the earlier
                payment landed, or the figure below looks wrong. */}
            {(fin.fees || []).filter((f) => f.isPaid).map((f, i) => (
              <Row key={`p${i}`} label={`${f.description} · paid`} value={money(f.amount)} />
            ))}
            <View style={styles.rule} />
            <Row label="To pay now" value={money(owing)} strong />
          </Card>
          <Text style={styles.hint}>An application fee is paid in full, so this is the whole amount outstanding.</Text>

          {fin.canPay && (
            <>
              <View style={styles.total}>
                <Row label="Application fees" value={money(owing)} />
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

                  {/* The cc-* tokens, not a bare autoComplete="on", which tells a
                      browser that autofill is allowed and nothing about what to put
                      in the box (WCAG 1.3.5 Identify Input Purpose, AA). Each
                      accessibilityLabel is the caption a sighted resident reads, word
                      for word, because a FieldLabel renders a separate element and
                      nothing ties it to the box underneath. */}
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
        </>
      )}

      {/* A Banner, rendered unconditionally, so it is a live region that exists
          before the text inside it does. The rates screen shipped this as a plain
          View once, and a blind ratepayer pressed Pay, heard nothing, and had no
          way to know the card had been declined. This is the only error channel
          on the card form. */}
      <Banner kind="error">{cardError}</Banner>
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
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', paddingVertical: 5 },
  rowLabel: { color: colors.textDim, fontSize: fs(13), flex: 1, paddingRight: spacing(3) },
  rowValue: { color: colors.text, fontSize: fs(13.5), textAlign: 'right', flexShrink: 1 },
  rowValueStrong: { fontWeight: '700', fontSize: fs(15) },
  rule: { height: 1, backgroundColor: colors.line, marginVertical: spacing(2) },
  total: { backgroundColor: colors.bg, borderRadius: radius.md, padding: spacing(3), marginTop: spacing(2) },
  /* 44 high, and for the same reason the rates card form is: this is a payment
     typed on a phone, often by somebody who is not confident doing it at all,
     and the box where a mis-tap costs money is the last place to be three pixels
     short of the product's own minimum. */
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
  tickWrap: { alignItems: 'center', marginBottom: spacing(4) },
  tick: { width: 54, height: 54, borderRadius: 27, backgroundColor: colors.success, alignItems: 'center', justifyContent: 'center' },
  thanks: { ...(type.h3 as any), color: colors.text, marginTop: spacing(3), textAlign: 'center' },
  fine: { color: colors.textDim, fontSize: fs(12.5), lineHeight: 18, marginTop: spacing(4) },
  /* moved from inline styles (Styling R3) */
  onBrand: { color: colors.onBrand },
  spacer3: { height: spacing(3) },
  inputCentre: { textAlign: 'center' },
}));
