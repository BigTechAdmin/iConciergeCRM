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
import { AnimalChangesPanel } from './AnimalChangesPanel';
import { money, shortDate } from '../util/format';
import type { AnimalFees, AnimalReceipt, ResidentAnimalDetail } from '../api/types';
import type { AppScreenProps } from '../navigation/types';

/**
 * One animal, with the card form to pay what is owed on it.
 *
 * ---- WHY THE DECLARATION IS ON THIS SCREEN -------------------------------
 * Because the control requirements on a declared dangerous dog are obligations
 * on the OWNER, not on the council: a compliant enclosure, a distinctive
 * collar, signage at the property, and desexing by a date. An owner who cannot
 * see the date is an owner who misses it and is then fined for missing it. What
 * is NOT shown is the council's grounds and its working notes, which are its
 * own record.
 *
 * ---- THE SURCHARGE ------------------------------------------------------
 * A card surcharge applies here and does not apply to a penalty notice, and the
 * difference is not an inconsistency. A penalty is fixed by regulation, so a
 * council collecting the penalty plus a percentage has collected more than the
 * penalty. A registration is a fee for a service, and recovering the merchant
 * fee on it is ordinary. It is shown BEFORE the card form, never only on the
 * receipt.
 */

/** A card is good until the LAST DAY of its expiry month, so the comparison is
 *  month against month. Conservative about what it refuses: anything it cannot
 *  read comes back false and is left to the format checks beside it. */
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
const DECL: Record<string, string> = { dangerous: 'dangerous', menacing: 'menacing', restricted: 'restricted' };

export function MyAnimalScreen({ navigation, route }: AppScreenProps<'MyAnimal'>) {
  const styles = useStyles();
  const { id } = route.params;
  const hosted = useHostedCardEntry();
  const [a, setA] = useState<ResidentAnimalDetail | null>(null);
  const [fin, setFin] = useState<AnimalFees | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [cardError, setCardError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState<AnimalReceipt | null>(null);
  const [card, setCard] = useState({ number: '', mm: '', yy: '', cvv: '', holder: '' });

  const load = useCallback(async () => {
    try {
      setError(null);
      const [detail, fees] = await Promise.all([portal.myAnimal(id), portal.myAnimalFees(id)]);
      setA(detail); setFin(fees);
    } catch (e: any) { setError(e?.message || 'Could not load this animal.'); }
    finally { setLoading(false); }
  }, [id]);
  /* On focus, like every other detail screen here: the council may have
     receipted this at the counter while the owner sat on the screen, and the
     honest answer then is "nothing to pay" rather than a live card form. */
  useFocusEffect(useCallback(() => { load(); }, [load]));

  const owing = Number(fin?.outstanding || 0);
  const pct = Number(fin?.cardSurchargePct || 0);
  const charged = Number(fin?.totalToCharge || owing);

  const pay = async () => {
    setCardError(null); setError(null);
    if (!(owing > 0)) { setCardError('There is nothing to pay on this animal.'); return; }
    /* Checked here as well as on the server, so the person is told before their
       card is touched rather than after the bank has declined it. */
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
      const r = await portal.payAnimal(id, {
        amount: owing,
        ...(hosted ? { hosted: true } : {
          cardNumber: digits, cvn: card.cvv.trim(),
          expiryMonth: card.mm.trim(), expiryYear: card.yy.trim(),
          cardHolder: card.holder.trim() || undefined,
        }),
      });
      setCard({ number: '', mm: '', yy: '', cvv: '', holder: '' });
      setReceipt(r);
      load();
    } catch (e: any) { setCardError(e?.message || 'Your card was declined. Please check the details and try again.'); }
    finally { setBusy(false); }
  };

  if (loading) return <Screen title="Animal" scroll={false}><Loading label="Loading…" /></Screen>;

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
          <Row label="Animal" value={receipt.animalNumber} />
          <View style={styles.rule} />
          <Row label="Registration paid" value={money(receipt.amount)} strong />
          {Number(receipt.surcharge) > 0 && <Row label="Card surcharge" value={money(receipt.surcharge)} />}
          <Row label="Charged to your card" value={money(receipt.charged ?? receipt.amount)} strong />
          <Row label="Card" value={`${receipt.cardType || 'Card'} ····${receipt.cardLast4 || ''}`} />
        </Card>
        <Text style={styles.fine}>
          Keep your receipt number. The registration is marked paid straight away and the council can see the payment
          immediately.
        </Text>
      </Screen>
    );
  }

  if (!a || !fin) {
    return <Screen title="Animal"><Banner kind="error">{error || 'This animal could not be loaded.'}</Banner></Screen>;
  }

  const permitOver = !!a.permitExpiresOn && a.permitExpiresOn < new Date().toISOString().slice(0, 10);

  return (
    <Screen title={a.name || a.animalNumber}
      footer={fin.canPay && owing > 0
        ? <Button title={busy ? 'Processing…' : `Pay ${money(charged)}`} busy={busy} onPress={pay} />
        : undefined}>
      <Banner kind="error">{error}</Banner>

      <View style={styles.head}>
        <Text style={styles.species}>
          {a.species === 'cat' ? 'Cat' : a.species === 'dog' ? 'Dog' : 'Animal'}
          {a.breed ? ` · ${a.breed}` : ''}
        </Text>
        {a.status !== 'active' && <StatusPill label={a.status} color={colors.textDim} />}
        {a.declaredAs && <StatusPill label={`Declared ${DECL[a.declaredAs] || a.declaredAs}`} color={colors.danger} />}
      </View>

      <Card>
        <Row label="Council number" value={a.animalNumber} />
        {!!a.colour && <Row label="Colour" value={a.colour} />}
        {!!a.sex && <Row label="Sex" value={a.sex} />}
        {!!a.dateOfBirth && <Row label="Date of birth" value={shortDate(a.dateOfBirth)} />}
        <Row label="Desexed" value={a.isDesexed ? (a.desexedDate ? shortDate(a.desexedDate) : 'Yes') : 'No'} />
        <View style={styles.rule} />
        {/* THE TWO OBLIGATIONS, SEPARATELY AND IN WORDS. A microchip by twelve
            weeks, a registration by six months. An owner told only
            "registered: no" cannot tell which of the two they have to do. */}
        <Row label="Microchipped" value={a.microchipNumber || 'Not recorded'} bad={!a.microchipNumber} />
        <Row label="Registered for life"
          value={a.isRegistered ? (a.registeredOn ? `Yes, since ${shortDate(a.registeredOn)}` : 'Yes') : 'No'}
          bad={!a.isRegistered && a.status === 'active'} strong />
        {!!a.permitExpiresOn && (
          <Row label="Annual permit"
            value={`${permitOver ? 'Expired ' : 'Runs to '}${shortDate(a.permitExpiresOn)}`}
            bad={permitOver} />
        )}
        {!!a.keptAt && <Row label="Kept at" value={a.keptAt} />}
      </Card>

      {!a.microchipNumber && a.status === 'active' && (
        <Banner kind="info">
          The council has no microchip number for this animal. A cat or dog has to be microchipped by twelve weeks of
          age, or at the point of sale. If yours is chipped, tell the council the number and we will put it on the
          register: it is the only thing that reunites an animal with its owner if it is picked up.
        </Banner>
      )}
      {!a.isRegistered && a.status === 'active' && (
        <Banner kind="error">
          This animal is not registered with the council. Registration is separate from microchipping, it lasts for the
          animal's life and it is taken once. Contact the council to register it.
        </Banner>
      )}
      {permitOver && (
        <Banner kind="error">
          The annual permit has expired. A permit is needed every year for a cat that is not desexed and for a declared
          dangerous or restricted dog, and it is separate from the lifetime registration.
        </Banner>
      )}

      {/* ---- THE DECLARATION, AND WHAT THE OWNER MUST DO ------------------- */}
      {a.declaration && (
        <>
          <Text style={styles.sectionHead}>
            {a.declaration.stage === 'declared' ? 'WHAT THIS DECLARATION REQUIRES OF YOU' : 'THE COUNCIL INTENDS TO DECLARE THIS DOG'}
          </Text>
          {a.declaration.stage === 'notice_of_intention' ? (
            <Banner kind="info">
              The council has given notice that it intends to declare this dog
              {' '}{DECL[a.declaration.declarationType] || a.declaration.declarationType}.
              {a.declaration.objectionClosesOn
                ? ` You can object until ${shortDate(a.declaration.objectionClosesOn)}, and the council cannot make the declaration before then.`
                : ' You can object before the council makes the declaration.'}
              {' '}Contact the council to object or to ask what it is based on.
            </Banner>
          ) : (
            <Card>
              <Row label="Declared" value={`${DECL[a.declaration.declarationType] || a.declaration.declarationType}${a.declaration.declaredDate ? ` on ${shortDate(a.declaration.declaredDate)}` : ''}`} strong />
              {a.declaration.enclosureRequired && (
                <Row label="A compliant enclosure"
                  value={a.declaration.enclosureCompliant === true ? 'Passed by the council'
                    : a.declaration.enclosureCompliant === false ? 'NOT compliant' : 'Not yet inspected'}
                  bad={a.declaration.enclosureCompliant === false} />
              )}
              <Row label="A distinctive collar"
                value={a.declaration.collarIssuedOn ? `Issued ${shortDate(a.declaration.collarIssuedOn)}` : 'Not issued yet'}
                bad={!a.declaration.collarIssuedOn} />
              <Row label="Signage at the property"
                value={a.declaration.signageDisplayed === true ? 'Displayed'
                  : a.declaration.signageDisplayed === false ? 'NOT displayed' : 'Not checked'}
                bad={a.declaration.signageDisplayed === false} />
              {!!a.declaration.desexingRequiredBy && (
                <Row label="Desexing required by" value={shortDate(a.declaration.desexingRequiredBy)}
                  bad={!a.isDesexed && a.declaration.desexingRequiredBy < new Date().toISOString().slice(0, 10)} strong />
              )}
            </Card>
          )}
          {a.declaration.stage === 'declared' && (
            <Text style={styles.fine}>
              These are requirements under the Companion Animals Act, not council preferences, and not meeting one of
              them is an offence. A declared dog also needs an annual permit. You can ask the council to revoke the
              declaration, and you can appeal it to the Local Court.
            </Text>
          )}
        </>
      )}

      {/* ---- WHAT IS OWED, AND THE CARD FORM ------------------------------ */}
      {/* Rendered whether or not there is a sentence to put in it, so the
          region exists before the message does. "There is nothing to pay on
          this animal" arrives after a card payment, without focus moving, and a
          banner created at the same moment as its text is announced to nobody
          (WCAG 4.1.3). Empty it draws nothing. */}
      <Banner kind="success">{fin.canPay ? '' : fin.whyNot || ''}</Banner>

      {fin.canPay && owing > 0 && (
        <>
          <Text style={styles.sectionHead}>WHAT YOU OWE</Text>
          <Card>
            {fin.lines.map((l, i) => (
              <Row key={i}
                label={l.kind === 'lifetime' ? 'Registration (for life)' : 'Annual permit'}
                value={money(l.outstanding)} />
            ))}
            <View style={styles.rule} />
            <Row label="To pay" value={money(owing)} strong />
          </Card>
          <Text style={styles.hint}>
            A registration fee is set by the Companion Animals Regulation, and part of what the council collects is paid
            to the Companion Animals Fund rather than kept.
          </Text>

          {!hosted && <Text style={styles.sectionHead}>CARD DETAILS</Text>}
          {/* THE SURCHARGE BEFORE THE FORM, NOT ON THE RECEIPT. A fee that
              appears only afterwards is a fee nobody agreed to. */}
          <View style={styles.total}>
            <Row label="Registration" value={money(owing)} />
            {pct > 0 && <Row label={`Card surcharge (${pct}%)`} value={money(fin.surcharge)} />}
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
              <View style={styles.brands}>
                {['VISA', 'MC', 'AMEX', 'Diners'].map((brand) => {
                  const want = brand === 'MC' ? 'Mastercard' : brand === 'VISA' ? 'Visa' : brand === 'AMEX' ? 'Amex' : 'Diners';
                  const active = cardType(card.number) === want;
                  return <View key={brand} style={[styles.brand, active && styles.brandOn]}><Text style={[styles.brandText, active && styles.onBrand]}>{brand}</Text></View>;
                })}
              </View>

              {/* The cc-* tokens, not a bare autoComplete="on", which tells a browser
                  that autofill is allowed and nothing about what to put in the box
                  (WCAG 1.3.5 Identify Input Purpose, AA). */}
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

      <Explainer summary="The other register your animal is on">
        <Text style={styles.review}>{a.carWording}</Text>
      </Explainer>

      {(a.poundName || a.poundPhone) && (
        <Explainer summary="If your animal goes missing">
          <Text style={styles.review}>
            Ring the council first. An animal that has been picked up is held
            {a.poundName ? ` at ${a.poundName}` : ' at the council’s pound'}
            {a.poundPhone ? `, on ${a.poundPhone}` : ''}. An animal that can be identified is held longer than one that
            cannot, which is the single best reason to make sure its microchip details are up to date.
          </Text>
        </Explainer>
      )}

      {/* A Banner rendered unconditionally, so it is a live region that exists
          before the text inside it does: somebody using a screen reader who
          presses Pay and hears nothing has no way to know the card was
          declined. */}
      {/* 21d: a new owner, a new address, a microchip, and renewing an annual permit. */}
      <AnimalChangesPanel animalId={id} onChanged={load} />
      <Banner kind="error">{cardError}</Banner>
    </Screen>
  );
}

function Row({ label, value, strong, bad }: { label: string; value: any; strong?: boolean; bad?: boolean }) {
  const styles = useStyles();
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={[styles.rowValue, strong && styles.rowValueStrong, bad && styles.dangerBold]}>{value ?? '—'}</Text>
    </View>
  );
}

const useStyles = makeStyles(() => ({
  head: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: spacing(2), marginBottom: spacing(3), flexWrap: 'wrap' },
  species: { ...(type.h3 as any), color: colors.text, flexShrink: 1 },
  sectionHead: { ...(type.label as any), color: colors.brand, letterSpacing: 0.6, marginTop: spacing(4), marginBottom: spacing(2) },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', paddingVertical: 4 },
  rowLabel: { color: colors.textDim, fontSize: fs(13), flex: 1, paddingRight: spacing(3) },
  rowValue: { color: colors.text, fontSize: fs(13.5), textAlign: 'right', flexShrink: 1 },
  rowValueStrong: { fontWeight: '700', fontSize: fs(15) },
  rule: { height: 1, backgroundColor: colors.line, marginVertical: spacing(2) },
  total: { backgroundColor: colors.bg, borderRadius: radius.md, padding: spacing(3), marginTop: spacing(2) },
  /* 44 high, for the reason every other card form here is: this is a payment
     typed on a phone, often by somebody not confident doing it at all, and the
     box where a mis-tap costs money is the last place to be three pixels short
     of the product's own minimum. */
  input: {
    borderWidth: 1, borderColor: colors.line, borderRadius: radius.md,
    paddingHorizontal: 12, paddingVertical: 11, minHeight: 44, fontSize: fs(15), color: colors.text, backgroundColor: colors.white,
  },
  hint: { color: colors.textDim, fontSize: fs(12.5), marginTop: 6, lineHeight: 18 },
  review: { color: colors.text, fontSize: fs(13.5), lineHeight: 20 },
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
  fine: { color: colors.textDim, fontSize: fs(12.5), lineHeight: 18, marginTop: spacing(3) },
  /* moved from inline styles (Styling R3) */
  onBrand: { color: colors.onBrand },
  spacer3: { height: spacing(3) },
  inputCentre: { textAlign: 'center' },
  dangerBold: { color: colors.danger, fontWeight: '700' },
}));
