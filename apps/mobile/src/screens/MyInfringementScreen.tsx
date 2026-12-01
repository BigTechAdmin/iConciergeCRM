import React, { useCallback, useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { Ionicons } from '../components/icons';
import { colors, radius, spacing, type, makeStyles, fs } from '../theme';
import { Screen } from '../components/Screen';
import { Banner, Button, Card, Explainer, Loading, StatusPill } from '../components/ui';
import { FieldLabel } from '../components/inputs';
import { useHostedCardEntry } from '../components/HostedCheckout';
import { portal } from '../api/portal';
import { money, shortDate } from '../util/format';
import type { InfringementFees, InfringementReceipt, ResidentInfringementDetail } from '../api/types';
import type { AppScreenProps } from '../navigation/types';

/**
 * One penalty notice, and the card form to pay it.
 *
 * ---- ONE SCREEN AND NOT TWO ----------------------------------------------
 * Every other payable thing in this app has a detail screen and a Pay screen,
 * because a permit or a venue booking has a life after the money: conditions,
 * approval, a certificate. A penalty notice has one. Somebody who opens theirs
 * has come to read what it was for and then to pay it or to argue with it, and
 * making them tap through to a second screen to pay is a tap that exists for the
 * architecture's benefit rather than theirs.
 *
 * ---- THREE RULES THAT ARE NOT THIS SCREEN'S CHOICE ------------------------
 * NO CARD SURCHARGE. Every other payment in this app can carry the council's
 * card fee. This one cannot: the penalty is fixed by regulation, so a council
 * collecting the penalty plus a percentage has collected more than the penalty,
 * which it has no power to do. There is no surcharge line here because there is
 * no surcharge, and the server would refuse one.
 *
 * PAID IN FULL. The counter can take part of a fine, because somebody is
 * standing there who can explain what is left. The app pays the whole thing, so
 * there is no amount box: the figure is the figure.
 *
 * NO REVIEW FORM. Asking for a review is a submission with a statutory decision
 * attached. A product that quietly accepted one into a table nobody watches
 * would have taken away the person's right without anybody deciding anything. So
 * the council's own wording for how to ask is shown instead, which they edit in
 * Infringement Settings.
 */

/** A card is good until the LAST DAY of its expiry month, so the comparison is
 *  month against month. Conservative about what it refuses: anything it cannot
 *  read comes back false and is left to the format checks beside it, so this can
 *  never be the thing that blocks a valid card. */
function cardExpired(mm: string, yy: string): boolean {
  const month = Number(String(mm).trim());
  const year = Number(String(yy).trim());
  if (!Number.isInteger(month) || month < 1 || month > 12) return false;
  if (!Number.isInteger(year) || year < 0 || year > 99) return false;
  const now = new Date();
  return (2000 + year) * 12 + (month - 1) < now.getFullYear() * 12 + now.getMonth();
}

const cardType = (num: string): string => {
  const n = num.replace(/\D/g, '');
  if (/^4/.test(n)) return 'Visa';
  if (/^(5[1-5]|2[2-7])/.test(n)) return 'Mastercard';
  if (/^3[47]/.test(n)) return 'Amex';
  if (/^3(0[0-5]|[68])/.test(n)) return 'Diners';
  return '';
};

export function MyInfringementScreen({ navigation, route }: AppScreenProps<'MyInfringement'>) {
  const styles = useStyles();
  const { id } = route.params;
  const hosted = useHostedCardEntry();
  const [n, setN] = useState<ResidentInfringementDetail | null>(null);
  const [fin, setFin] = useState<InfringementFees | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [cardError, setCardError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState<InfringementReceipt | null>(null);
  const [card, setCard] = useState({ number: '', mm: '', yy: '', cvv: '', holder: '' });

  const load = useCallback(async () => {
    try {
      setError(null);
      const [detail, fees] = await Promise.all([portal.myInfringement(id), portal.myInfringementFees(id)]);
      setN(detail); setFin(fees);
    } catch (e: any) { setError(e?.message || 'Could not load this penalty notice.'); }
    finally { setLoading(false); }
  }, [id]);
  /* On focus, like every other detail screen in this app: the council may have
     receipted this at the counter, or withdrawn it on review, while the resident
     sat on the screen — and the honest answer then is "nothing to pay" rather
     than a live card form. */
  useFocusEffect(useCallback(() => { load(); }, [load]));

  const owing = Number(fin?.outstanding || 0);
  const overdue = !!n?.dueDate && owing > 0 && n.dueDate < new Date().toISOString().slice(0, 10);

  const pay = async () => {
    setCardError(null); setError(null);
    if (!(owing > 0)) { setCardError('There is nothing to pay on this notice.'); return; }
    /* Each of these is checked on the server too. They are checked HERE so the
       person is told before their card is touched, rather than after the bank
       has declined it and left them guessing which box was wrong. */
    const digits = card.number.replace(/\D/g, '');
    if (!hosted) {
      if (digits.length < 12) { setCardError('Enter a valid card number.'); return; }
      if (!/^\d{1,2}$/.test(card.mm.trim()) || Number(card.mm) < 1 || Number(card.mm) > 12) { setCardError('Enter a valid expiry month (01-12).'); return; }
      if (!/^\d{2}$/.test(card.yy.trim())) { setCardError('Enter the expiry year (YY).'); return; }
      if (cardExpired(card.mm, card.yy)) { setCardError('That expiry date has passed. Check the month and year, or use another card.'); return; }
      if (!/^\d{3,4}$/.test(card.cvv.trim())) { setCardError('Enter the 3-4 digit card security number (CVN).'); return; }
    }
    setBusy(true);
    try {
      const r = await portal.payInfringement(id, {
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

  if (loading) return <Screen title="Penalty notice" scroll={false}><Loading label="Loading…" /></Screen>;

  // ---- After a successful payment: the receipt, and nothing else -----------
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
          <Row label="Notice" value={receipt.noticeNumber} />
          <View style={styles.rule} />
          <Row label="Penalty paid" value={money(receipt.amount)} strong />
          <Row label="Card" value={`${receipt.cardType || 'Card'} ····${receipt.cardLast4 || ''}`} />
        </Card>
        <Text style={styles.fine}>
          Keep your receipt number. The notice is marked paid straight away and nothing further is owed on it. No card
          fee was added: the penalty is set by regulation, so the amount charged is the amount of the penalty.
        </Text>
      </Screen>
    );
  }

  if (!n || !fin) {
    return <Screen title="Penalty notice"><Banner kind="error">{error || 'This notice could not be loaded.'}</Banner></Screen>;
  }

  return (
    <Screen title={n.noticeNumber}
      footer={fin.canPay && owing > 0
        ? <Button title={busy ? 'Processing…' : `Pay ${money(owing)}`} busy={busy} onPress={pay} />
        : undefined}>
      <Banner kind="error">{error}</Banner>

      {/* ---- THE FOUR FACTS, IN THE ORDER THEY ARE ASKED IN ---------------- */}
      <View style={styles.head}>
        <Text style={styles.offence}>{n.offence}</Text>
        {n.status === 'withdrawn' && <StatusPill label="Withdrawn" color={colors.textDim} />}
        {n.status === 'cautioned' && <StatusPill label="Caution given" color={colors.textDim} />}
        {n.status === 'under_review' && <StatusPill label="Under review" color={colors.brand} />}
        {owing <= 0 && !['withdrawn', 'cautioned'].includes(n.status) && <StatusPill label="Paid" color={colors.success} />}
      </View>

      <Card>
        <Row label="When" value={shortDate(n.offenceAt)} />
        {!!n.locationText && <Row label="Where" value={n.locationText} />}
        {!!n.plate && <Row label="Vehicle" value={`${n.plate}${n.plateState ? ` (${n.plateState})` : ''}`} />}
        <Row label="Issued under" value={`${n.legislation || ''}${n.clause ? ` ${n.clause}` : ''}`.trim() || '—'} />
        <View style={styles.rule} />
        <Row label="Penalty" value={money(n.amount)} />
        {Number(n.amountPaid) > 0 && <Row label="Already paid" value={money(n.amountPaid)} />}
        <Row label={owing > 0 ? 'To pay' : 'Outstanding'} value={money(owing)} strong />
        {owing > 0 && !!n.dueDate && (
          <Row label={overdue ? 'Was due' : 'Due by'} value={shortDate(n.dueDate)} />
        )}
      </Card>

      {overdue && (
        <Banner kind="error">
          This notice is past its due date. Paying it now still settles it with the council. If it has already been
          referred for enforcement, contact the council before you pay so they can tell you where it stands.
        </Banner>
      )}

      {/* ---- WHY THERE IS NOTHING TO PAY, WHERE THERE IS NOTHING TO PAY ----
          `whyNot` is the server's sentence and not this screen's guess, so a
          withdrawn notice, a caution, a settled one and one that has gone to a
          court each read as the thing they are instead of all four reading as a
          card form that is missing. */}
      {!fin.canPay && !!fin.whyNot && <Banner kind="info">{fin.whyNot}</Banner>}

      {/* ---- HOW TO ASK THE COUNCIL TO LOOK AGAIN -------------------------- */}
      {!['withdrawn', 'cautioned'].includes(n.status) && (
        <Explainer summary="I do not think I should have been given this">
          <Text style={styles.review}>{n.reviewWording}</Text>
          <Text style={styles.reviewNote}>
            Asking for a review is free, and while the council is considering it you are not chased for payment and the
            notice is not referred for enforcement.
          </Text>
        </Explainer>
      )}

      {/* ---- THE CARD FORM ------------------------------------------------- */}
      {fin.canPay && owing > 0 && (
        <>
          {!hosted && <Text style={styles.sectionHead}>CARD DETAILS</Text>}
          <View style={styles.total}>
            <Row label="Penalty" value={money(owing)} />
            <View style={styles.rule} />
            <Row label="Total charged to your card" value={money(owing)} strong />
          </View>
          <Text style={styles.hint}>
            No card fee is added. A penalty is set by regulation, so the amount charged is the amount of the penalty,
            and it is paid in full.
          </Text>

          {hosted ? (
            <Text style={styles.secure}>
              <Ionicons name="lock-closed" size={11} color={colors.textDim} />{' '}
              Your card is entered on the bank's own secure page, which opens when you pay. Your card details are never sent to the council.
            </Text>
          ) : (
            <>
              <View style={styles.brands}>
                {['VISA', 'MC', 'AMEX', 'Diners'].map((brand) => {
                  const want = brand === 'MC' ? 'Mastercard' : brand === 'VISA' ? 'Visa' : brand === 'AMEX' ? 'Amex' : 'Diners';
                  const active = cardType(card.number) === want;
                  return <View key={brand} style={[styles.brand, active && styles.brandOn]}><Text style={[styles.brandText, active && styles.onBrand]}>{brand}</Text></View>;
                })}
              </View>

              {/* The cc-* tokens, not a bare autoComplete="on", which tells a browser
                  that autofill is allowed and nothing about what to put in the box
                  (WCAG 1.3.5 Identify Input Purpose, AA). Each accessibilityLabel is
                  the caption a sighted resident reads, word for word, because a
                  FieldLabel renders a separate element and nothing ties it to the box
                  underneath. */}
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
                Processed securely through the council's payment gateway. Your full card number is never stored — only the
                card type and last 4 digits are kept on the receipt.
              </Text>
            </>
          )}
        </>
      )}

      {/* A Banner rendered unconditionally, so it is a live region that exists
          before the text inside it does: a resident using a screen reader who
          presses Pay and hears nothing has no way to know the card was
          declined. This is the only error channel on the card form. */}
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
  head: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: spacing(2), marginBottom: spacing(3), flexWrap: 'wrap' },
  offence: { ...(type.h3 as any), color: colors.text, flexShrink: 1 },
  sectionHead: { ...(type.label as any), color: colors.brand, letterSpacing: 0.6, marginTop: spacing(4), marginBottom: spacing(2) },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', paddingVertical: 5 },
  rowLabel: { color: colors.textDim, fontSize: fs(13), flex: 1, paddingRight: spacing(3) },
  rowValue: { color: colors.text, fontSize: fs(13.5), textAlign: 'right', flexShrink: 1 },
  rowValueStrong: { fontWeight: '700', fontSize: fs(15) },
  rule: { height: 1, backgroundColor: colors.line, marginVertical: spacing(2) },
  total: { backgroundColor: colors.bg, borderRadius: radius.md, padding: spacing(3), marginTop: spacing(2) },
  /* 44 high, for the reason the rates and permit card forms are: this is a
     payment typed on a phone, often by somebody who is not confident doing it at
     all, and the box where a mis-tap costs money is the last place to be three
     pixels short of the product's own minimum. */
  input: {
    borderWidth: 1, borderColor: colors.line, borderRadius: radius.md,
    paddingHorizontal: 12, paddingVertical: 11, minHeight: 44, fontSize: fs(15), color: colors.text, backgroundColor: colors.white,
  },
  hint: { color: colors.textDim, fontSize: fs(12.5), marginTop: 6, lineHeight: 18 },
  review: { color: colors.text, fontSize: fs(13.5), lineHeight: 20 },
  reviewNote: { color: colors.textDim, fontSize: fs(12.5), lineHeight: 18, marginTop: spacing(2) },
  splitRow: { flexDirection: 'row', marginTop: spacing(3) },
  thirdCell: { flex: 1, marginRight: 10 },
  thirdCellLast: { flex: 1 },
  brands: { flexDirection: 'row', flexWrap: 'wrap', rowGap: 8, marginBottom: spacing(3), marginTop: spacing(3) },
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
