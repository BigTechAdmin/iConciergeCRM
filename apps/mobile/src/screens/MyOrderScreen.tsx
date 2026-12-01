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
import type { OrderFees, OrderReceipt, ResidentOrderDetail } from '../api/types';
import type { AppScreenProps } from '../navigation/types';

/**
 * One order or notice, with the one thing the person can actually do about it.
 *
 * ---- THE REPRESENTATION BOX IS THE POINT OF THIS SCREEN ------------------
 * Before giving an order a council has to tell the recipient what is coming and
 * CONSIDER what they say about it. That is a statutory step, not a courtesy, and
 * "the council did not consider my representations" is the ground an order is
 * set aside on. A person with a fortnight to answer should not spend part of it
 * finding the right mailbox, so the box is here, it says how long is left, and
 * what they write lands in the register where the council has to deal with it.
 *
 * ---- WHY THE WHOLE ORDER IS SHOWN ---------------------------------------
 * The circumstances, the terms and the reasons were all on the document served
 * on this person. There is nothing to withhold, and an app that showed only
 * "an order was given" would make them ring the council to be read their own
 * order back to them.
 *
 * ---- WHAT IS DELIBERATELY NOT HERE --------------------------------------
 * WHOEVER REPORTED IT, and who else the council served. See MyOrdersScreen.
 *
 * AN APPEAL FORM. An appeal against an order is lodged in the Land and
 * Environment Court and not with the council, so a form here would look like one
 * and do nothing. What is here instead is the council's own wording and the
 * period it states, which is the honest version.
 */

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
const ACT_NAME: Record<string, string> = {
  lg_act: 'Local Government Act 1993',
  epa_act: 'Environmental Planning and Assessment Act 1979',
  other: '',
};
const FOUND: Record<string, string> = {
  complied: 'Complied with',
  part_complied: 'Partly complied with',
  not_complied: 'Not complied with',
  could_not_inspect: 'The officer could not inspect',
};

export function MyOrderScreen({ navigation, route }: AppScreenProps<'MyOrder'>) {
  const styles = useStyles();
  const { id } = route.params;
  const hosted = useHostedCardEntry();
  const [o, setO] = useState<ResidentOrderDetail | null>(null);
  const [fin, setFin] = useState<OrderFees | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [repText, setRepText] = useState('');
  const [repError, setRepError] = useState<string | null>(null);
  const [repSent, setRepSent] = useState<string | null>(null);
  const [repBusy, setRepBusy] = useState(false);
  const [cardError, setCardError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState<OrderReceipt | null>(null);
  const [card, setCard] = useState({ number: '', mm: '', yy: '', cvv: '', holder: '' });

  const load = useCallback(async () => {
    try {
      setError(null);
      const [detail, fees] = await Promise.all([portal.myOrder(id), portal.myOrderFees(id)]);
      setO(detail); setFin(fees);
    } catch (e: any) { setError(e?.message || 'Could not load this order.'); }
    finally { setLoading(false); }
  }, [id]);
  /* On focus, like every other detail screen here. The period for
     representations can close while somebody is sitting on this screen, and the
     honest answer then is that it has closed rather than a live box that will be
     refused when they press send. */
  useFocusEffect(useCallback(() => { load(); }, [load]));

  const owing = Number(fin?.outstanding || 0);
  const pct = Number(fin?.cardSurchargePct || 0);
  const charged = Number(fin?.totalToCharge || owing);

  const sendRepresentation = async () => {
    setRepError(null);
    const text = repText.trim();
    if (!text) { setRepError('Write what you would like the council to consider.'); return; }
    setRepBusy(true);
    try {
      const r = await portal.addOrderRepresentation(id, { detail: text });
      setRepText('');
      setRepSent(r.note);
      load();
    } catch (e: any) { setRepError(e?.message || 'That could not be sent. Please try again, or contact the council.'); }
    finally { setRepBusy(false); }
  };

  const pay = async () => {
    setCardError(null); setError(null);
    if (!(owing > 0)) { setCardError('There is nothing to pay on this order.'); return; }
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
      const r = await portal.payOrder(id, {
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

  if (loading) return <Screen title="Order" scroll={false}><Loading label="Loading…" /></Screen>;

  if (receipt) {
    return (
      <Screen title="Payment received"
        footer={<Button title="Done" onPress={() => { setReceipt(null); navigation.goBack(); }} />}>
        <View style={styles.tickWrap}>
          <View style={styles.tick}><Ionicons name="checkmark" size={30} color={colors.onBrand} /></View>
          <Text style={styles.thanks}>Thank you, your payment has gone through.</Text>
        </View>
        <Card>
          <Row label="Receipt number" value={receipt.councilReceipt} strong />
          <Row label="Order" value={receipt.orderNumber} />
          <View style={styles.rule} />
          <Row label="Cost of the work" value={money(receipt.amount)} strong />
          {Number(receipt.surcharge) > 0 && <Row label="Card surcharge" value={money(receipt.surcharge)} />}
          <Row label="Charged to your card" value={money(receipt.charged ?? receipt.amount)} strong />
          <Row label="Card" value={`${receipt.cardType || 'Card'} ····${receipt.cardLast4 || ''}`} />
        </Card>
        <Text style={styles.fine}>
          Keep your receipt number. The council can see the payment immediately.
        </Text>
      </Screen>
    );
  }

  if (!o || !fin) {
    return <Screen title="Order"><Banner kind="error">{error || 'This order could not be loaded.'}</Banner></Screen>;
  }

  const over = o.stage === 'given' && o.compliance !== 'complied'
    && !!o.complyBy && o.complyBy < new Date().toISOString().slice(0, 10);
  const actLine = [ACT_NAME[o.act] || '', o.provision || ''].filter(Boolean).join(' ');

  return (
    <Screen title={o.isProposal ? 'Notice of intention' : 'Order'}
      footer={owing > 0 && fin.canPay
        ? <Button title={busy ? 'Paying…' : `Pay ${money(charged)}`} onPress={pay} disabled={busy} />
        : o.canMakeRepresentation
          ? <Button title={repBusy ? 'Sending…' : 'Send to the council'} onPress={sendRepresentation} disabled={repBusy} />
          : undefined}>
      <Banner kind="error">{error}</Banner>

      <View style={styles.head}>
        <Text style={styles.title}>{o.orderTypeName}</Text>
        <StatusPill
          label={o.isProposal ? (o.representationsOpen ? 'You can respond' : 'With the council')
            : o.stage === 'given' ? (over ? 'Overdue' : 'Given')
            : o.stage === 'not_given' ? 'No order given'
            : o.stage === 'withdrawn' ? 'Withdrawn'
            : o.stage === 'revoked' ? 'Revoked' : 'Set aside'}
          color={o.representationsOpen || over ? colors.warn
            : ['not_given', 'withdrawn', 'revoked'].includes(o.stage) ? colors.success : colors.textDim} />
      </View>
      <Text style={styles.meta}>
        {o.orderNumber}{actLine ? ` · under the ${actLine}` : ''}
        {o.locationText ? ` · ${o.locationText}` : ''}
      </Text>

      {/* ---- THE ONE THING THAT MATTERS, AT THE TOP ----------------------- */}
      {o.isProposal && o.representationsOpen && (
        <View style={styles.callout}>
          <Text style={styles.calloutTitle}>This is a proposal, not an order yet</Text>
          <Text style={styles.calloutBody}>
            The council is telling you what it proposes to require so that you can respond first. You have until
            {' '}<Text style={styles.bold}>{shortDate(o.representationsCloseOn)}</Text>. The council has to consider what
            you say before it decides, and it can decide to give the order as proposed, to change it, or not to give one
            at all.
          </Text>
        </View>
      )}
      {o.isProposal && !o.representationsOpen && (
        <View style={styles.calloutQuiet}>
          <Text style={styles.calloutBody}>
            The period for responding closed on {shortDate(o.representationsCloseOn)} and the council is considering the
            matter. You will be told what it decides. If there is something you still want considered, contact the
            council: it can take a late response, and it will be recorded as a late one.
          </Text>
        </View>
      )}
      {o.stage === 'given' && (
        <View style={over ? styles.callout : styles.calloutQuiet}>
          <Text style={styles.calloutTitle}>
            {over ? `This was to be done by ${shortDate(o.complyBy)}` : `To be done by ${shortDate(o.complyBy)}`}
          </Text>
          <Text style={styles.calloutBody}>
            {over
              ? 'If the work has been done, contact the council so it can inspect and record it. If you need longer, ask: the council can extend the period, and it would rather extend it than take the next step.'
              : 'If you need longer, contact the council before the date rather than after it.'}
            {o.recoveryWording ? ` ${o.recoveryWording}` : ''}
          </Text>
        </View>
      )}
      {o.stage === 'not_given' && (
        <View style={styles.calloutGood}>
          <Text style={styles.calloutTitle}>The council decided not to give an order</Text>
          <Text style={styles.calloutBody}>{o.notGivenReason}</Text>
        </View>
      )}
      {o.stage === 'withdrawn' && (
        <View style={styles.calloutGood}>
          <Text style={styles.calloutTitle}>The notice was withdrawn</Text>
          <Text style={styles.calloutBody}>{o.withdrawalReason}</Text>
        </View>
      )}
      {o.stage === 'revoked' && (
        <View style={styles.calloutGood}>
          <Text style={styles.calloutTitle}>The order was revoked</Text>
          <Text style={styles.calloutBody}>{o.revocationReason}</Text>
        </View>
      )}
      {o.stage === 'set_aside' && (
        <View style={styles.calloutQuiet}>
          <Text style={styles.calloutTitle}>The order was set aside on appeal</Text>
          <Text style={styles.calloutBody}>It no longer requires anything of you.</Text>
        </View>
      )}

      {/* ---- WHAT IT SAYS ------------------------------------------------- */}
      <Text style={styles.sectionHead}>{o.isProposal ? 'WHAT IS PROPOSED' : 'WHAT THE ORDER REQUIRES'}</Text>
      <Card>
        <Text style={styles.body}>{o.terms || 'The terms have not been set out yet.'}</Text>
        {o.isProposal && (
          <Text style={styles.hint}>
            These are the terms the council proposes. If it gives the order, these may change in the light of what you
            say.
          </Text>
        )}
        {o.modificationDetail && (
          <Text style={styles.hint}>
            This order was given in modified terms after your response was considered. What changed:
            {' '}{o.modificationDetail}
          </Text>
        )}
        {o.extendedTo && (
          <>
            <View style={styles.rule} />
            <Row label="Period extended to" value={shortDate(o.extendedTo)} strong />
            {o.extensionReason ? <Text style={styles.hint}>{o.extensionReason}</Text> : null}
          </>
        )}
      </Card>

      <Text style={styles.sectionHead}>WHY</Text>
      <Card>
        {o.grounds ? <>
          <Text style={styles.label}>What the council found</Text>
          <Text style={styles.body}>{o.grounds}</Text>
        </> : null}
        {o.reasons ? <>
          <View style={styles.rule} />
          <Text style={styles.label}>The council’s reasons for the order</Text>
          <Text style={styles.body}>{o.reasons}</Text>
        </> : null}
        {o.emergencyGrounds ? <>
          <View style={styles.rule} />
          <Text style={styles.label}>Why you were not told beforehand</Text>
          <Text style={styles.body}>{o.emergencyGrounds}</Text>
        </> : null}
        {!o.grounds && !o.reasons && <Text style={styles.body}>Nothing has been recorded yet.</Text>}
      </Card>

      <Card>
        <Row label="Given to" value={`${o.recipientName}${o.recipientRole ? ` (as ${o.recipientRole})` : ''}`} />
        {o.intentionServedAt && <Row label="You were told on" value={shortDate(o.intentionServedAt)} />}
        {o.givenAt && <Row label="Order given" value={shortDate(o.givenAt)} />}
        {o.compliedAt && <Row label="Recorded as done" value={shortDate(o.compliedAt)} />}
        {o.appealLodgedAt && (
          <Row label="Appeal lodged" value={`${shortDate(o.appealLodgedAt)}${o.appealOutcome ? ` · ${o.appealOutcome.replace('_', ' ')}` : ''}`} />
        )}
      </Card>

      {/* ---- WHAT YOU SAID, AND WHAT THE COUNCIL MADE OF IT -------------- */}
      {o.representations.length > 0 && (
        <>
          <Text style={styles.sectionHead}>WHAT YOU SENT THE COUNCIL</Text>
          {o.representations.map((r) => (
            <Card key={r.id}>
              <Text style={styles.label}>
                {shortDate(r.madeAt)}{r.isLate ? ' · after the period closed' : ''}
              </Text>
              <Text style={styles.body}>{r.detail}</Text>
              <View style={styles.rule} />
              {r.consideredAt
                ? <>
                    <Text style={[styles.label, styles.success]}>Considered {shortDate(r.consideredAt)}</Text>
                    <Text style={styles.body}>{r.considerationNote}</Text>
                  </>
                : <Text style={styles.hint}>
                    The council has this and has not recorded a decision on it yet. It has to consider it before it
                    decides whether to give the order.
                  </Text>}
            </Card>
          ))}
        </>
      )}

      {/* ---- THE BOX ------------------------------------------------------ */}
      {o.canMakeRepresentation && !repSent && (
        <>
          <Text style={styles.sectionHead}>RESPOND TO THE COUNCIL</Text>
          <FieldLabel>What you would like the council to consider</FieldLabel>
          <TextInput accessibilityLabel="What you would like the council to consider"
            value={repText} onChangeText={setRepText} multiline
            placeholder="For example: the work has already been done, or you need longer, or the council has the wrong premises"
            placeholderTextColor={colors.textDim} style={styles.textarea} />
          <Text style={styles.hint}>
            This goes on the council’s file as a formal response to the notice, and the council has to consider it before
            it decides. You have until {shortDate(o.representationsCloseOn)}.
          </Text>
        </>
      )}
      {repSent && (
        <>
          <Text style={styles.sectionHead}>RESPONSE SENT</Text>
          <Card><Text style={styles.body}>{repSent}</Text></Card>
        </>
      )}

      {/* ---- WHAT THE COUNCIL FOUND -------------------------------------- */}
      {o.inspections.length > 0 && (
        <>
          <Text style={styles.sectionHead}>WHEN THE COUNCIL CAME TO LOOK</Text>
          {o.inspections.map((i, n) => (
            <Card key={n}>
              <Row label={shortDate(i.inspectedOn)} value={FOUND[i.found] || i.found}
                bad={i.found === 'not_complied'} strong />
              {i.detail ? <Text style={styles.body}>{i.detail}</Text> : null}
            </Card>
          ))}
        </>
      )}

      {/* ---- THE WORK AND THE MONEY -------------------------------------- */}
      {o.work.length > 0 && (
        <>
          <Text style={styles.sectionHead}>WORK THE COUNCIL CARRIED OUT</Text>
          {o.work.map((w, n) => (
            <Card key={n}>
              <Row label={shortDate(w.carriedOutOn)} value={money(w.cost)} strong />
              <Text style={styles.body}>{w.description}</Text>
              {w.chargeNumber && (
                <Text style={styles.hint}>
                  Invoice {w.chargeNumber}{Number(w.outstanding) > 0 ? `, ${money(w.outstanding)} outstanding` : ', paid'}
                </Text>
              )}
            </Card>
          ))}
        </>
      )}

      {owing > 0 && fin.canPay && (
        <>
          {!hosted && <Text style={styles.sectionHead}>CARD DETAILS</Text>}
          {/* THE SURCHARGE BEFORE THE FORM, NOT ON THE RECEIPT. A fee that
              appears only afterwards is a fee nobody agreed to. */}
          <View style={styles.total}>
            <Row label="Cost of the work" value={money(owing)} />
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
                Processed securely through the council's payment gateway. Your full card number is never stored, only the
                card type and last 4 digits are kept on the receipt.
              </Text>
            </>
          )}
        </>
      )}
      {!fin.canPay && !!fin.whyNot && o.work.length > 0 && (
        <Text style={styles.hint}>{fin.whyNot}</Text>
      )}

      <Explainer summary="If you disagree with this order">
        <Text style={styles.body}>
          {o.appealWording
            || 'You can appeal against an order to the Land and Environment Court. The time to lodge an appeal is set by the Act and the council will tell you what it is; contact the council, or seek your own advice, before the period runs out.'}
          {o.appealWindowDays ? ` The council states a period of ${o.appealWindowDays} days.` : ''}
        </Text>
        <Text style={styles.hint}>
          An appeal is lodged with the Court and not with the council, which is why there is no form here. If you think
          the council has the wrong premises or the wrong person, ring the council first: that is usually quicker than
          either of you going to court.
        </Text>
      </Explainer>

      {/* Banners rendered unconditionally, so each is a live region that exists
          before the text inside it does: somebody using a screen reader who
          presses a button and hears nothing has no way to know it failed. */}
      <Banner kind="error">{repError || ''}</Banner>
      <Banner kind="error">{cardError || ''}</Banner>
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
  head: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: spacing(2), flexWrap: 'wrap' },
  title: { ...(type.h3 as any), color: colors.text, flexShrink: 1 },
  meta: { color: colors.textDim, fontSize: fs(12.5), lineHeight: 18, marginTop: 2, marginBottom: spacing(3) },
  sectionHead: { ...(type.label as any), color: colors.brand, letterSpacing: 0.6, marginTop: spacing(4), marginBottom: spacing(2) },
  label: { ...(type.label as any), color: colors.textDim, marginBottom: 2 },
  body: { color: colors.text, fontSize: fs(13.5), lineHeight: 20 },
  bold: { fontWeight: '700' },
  callout: { backgroundColor: colors.warnBg, borderRadius: radius.md, padding: spacing(3), marginBottom: spacing(2) },
  calloutQuiet: { backgroundColor: colors.bg, borderRadius: radius.md, padding: spacing(3), marginBottom: spacing(2) },
  calloutGood: { backgroundColor: colors.successBg, borderRadius: radius.md, padding: spacing(3), marginBottom: spacing(2) },
  calloutTitle: { ...(type.label as any), color: colors.text, fontWeight: '700', marginBottom: 4 },
  calloutBody: { color: colors.text, fontSize: fs(13.5), lineHeight: 20 },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', paddingVertical: 4 },
  rowLabel: { color: colors.textDim, fontSize: fs(13), flex: 1, paddingRight: spacing(3) },
  rowValue: { color: colors.text, fontSize: fs(13.5), textAlign: 'right', flexShrink: 1 },
  rowValueStrong: { fontWeight: '700', fontSize: fs(15) },
  rule: { height: 1, backgroundColor: colors.line, marginVertical: spacing(2) },
  total: { backgroundColor: colors.bg, borderRadius: radius.md, padding: spacing(3), marginTop: spacing(2) },
  input: {
    borderWidth: 1, borderColor: colors.line, borderRadius: radius.md,
    paddingHorizontal: 12, paddingVertical: 11, minHeight: 44, fontSize: fs(15), color: colors.text, backgroundColor: colors.white,
  },
  textarea: {
    borderWidth: 1, borderColor: colors.line, borderRadius: radius.md,
    paddingHorizontal: 12, paddingVertical: 11, minHeight: 120, fontSize: fs(15), color: colors.text,
    backgroundColor: colors.white, textAlignVertical: 'top',
  },
  hint: { color: colors.textDim, fontSize: fs(12.5), marginTop: 6, lineHeight: 18 },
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
  success: { color: colors.success },
  onBrand: { color: colors.onBrand },
  spacer3: { height: spacing(3) },
  inputCentre: { textAlign: 'center' },
  dangerBold: { color: colors.danger, fontWeight: '700' },
}));
