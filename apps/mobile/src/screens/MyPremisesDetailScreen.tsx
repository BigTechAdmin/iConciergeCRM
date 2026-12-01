import React, { useCallback, useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { Ionicons } from '../components/icons';
import { colors, radius, spacing, type, makeStyles, fs } from '../theme';
import { Screen } from '../components/Screen';
import { Banner, Button, Card, Explainer, Loading, StatusPill } from '../components/ui';
import { FieldLabel, Select } from '../components/inputs';
import { useHostedCardEntry } from '../components/HostedCheckout';
import { portal } from '../api/portal';
import { money, shortDate } from '../util/format';
import type { PremisesFees, PremisesReceipt, ResidentPremisesDetail } from '../api/types';
import type { AppScreenProps } from '../navigation/types';

/**
 * One premises, with everything the officer left on the counter and the one
 * thing the business can do about it.
 *
 * ---- THE REVIEW BOX IS THE POINT OF THIS SCREEN --------------------------
 * A business that has been scored has a short window to ask the council to look
 * at the score again, on one of a small number of grounds, and the council has
 * to answer with reasons. A window measured in days is one where the afternoon
 * spent finding the right form is a material part of it, so the box is here, it
 * says how long is left, and what they write lands on the council's register as
 * the submission its reasons have to answer rather than as a message in a
 * mailbox.
 *
 * ---- WHY EVERY FINDING IS SHOWN -----------------------------------------
 * The officer leaves the inspection report on the premises, so the findings and
 * their points are already this business's. The whole scheme rests on a
 * proprietor being able to see what cost them the points, and a screen showing
 * "3 stars" and nothing else would make a telephone call the only route to an
 * answer, inside a window of days.
 *
 * ---- WHAT IS DELIBERATELY NOT HERE --------------------------------------
 * THE OFFICER'S NAME. The finding and the date are what the business needs; the
 * name of the person who wrote it is how an argument about a score becomes an
 * argument about a person. The council's internal file note is not here either.
 *
 * A SWITCH FOR THE CONSENT TO PUBLISH. Whether the council may put a rating on
 * its website is an agreement given to the council and recorded by an officer. A
 * toggle here would be an opt-out exercised the week a premises scored badly,
 * which is not the same thing at all. What the council currently holds is shown.
 *
 * MARKING A FINDING AS FIXED. Putting something right is good and does not
 * change what was found on the day. The council records it; it does not move the
 * score, and the way to a better rating is the next inspection.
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

const VISIT: Record<string, string> = {
  routine: 'Routine inspection',
  initial: 'First inspection',
  re_inspection: 'Re-inspection',
  rating_review: 'Rating review inspection',
  complaint: 'Complaint visit',
  follow_up: 'Follow-up visit',
};
const AREA: Record<string, string> = {
  legislation: 'Food legislation compliance',
  handling: 'Food storage, preparation, handling and display',
  cleaning: 'Cleaning and sanitising',
  hygiene: 'Food handler hygiene',
  temperature: 'Food temperature control',
  maintenance: 'Maintenance and construction',
  pests: 'Pest control',
  waste: 'Waste control',
};
/* The grounds a review may be asked on. Four, and no "something else": the
   council can only answer a ground it is allowed to consider, and a free-text
   box would be inviting a request that then had to be refused. */
const GROUNDS: Array<{ value: string; label: string }> = [
  { value: 'code_interpretation', label: 'How the Code or the Act was interpreted' },
  { value: 'breach_score', label: 'The points given to one of the findings' },
  { value: 'total_score', label: 'The total score' },
  { value: 'breach_category', label: 'The category a finding was put in' },
];
const groundLabel = (g?: string | null) => GROUNDS.find((x) => x.value === g)?.label || g || '—';
const OUTCOME: Record<string, string> = {
  no_change: 'The rating was left unchanged',
  increased: 'The rating was raised',
  decreased: 'The rating was lowered',
};

export function MyPremisesDetailScreen({ navigation, route }: AppScreenProps<'MyPremisesDetail'>) {
  const styles = useStyles();
  const { id } = route.params;
  const hosted = useHostedCardEntry();
  const [p, setP] = useState<ResidentPremisesDetail | null>(null);
  const [fin, setFin] = useState<PremisesFees | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [ground, setGround] = useState<string | null>('total_score');
  const [submission, setSubmission] = useState('');
  const [revError, setRevError] = useState<string | null>(null);
  const [revSent, setRevSent] = useState<string | null>(null);
  const [revBusy, setRevBusy] = useState(false);
  const [cardError, setCardError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState<PremisesReceipt | null>(null);
  const [card, setCard] = useState({ number: '', mm: '', yy: '', cvv: '', holder: '' });

  const load = useCallback(async () => {
    try {
      setError(null);
      const [detail, fees] = await Promise.all([portal.myPremisesDetail(id), portal.myPremisesFees(id)]);
      setP(detail); setFin(fees);
    } catch (e: any) { setError(e?.message || 'Could not load this premises.'); }
    finally { setLoading(false); }
  }, [id]);
  /* On focus, like every other detail screen here. The window to ask for a
     review can close while somebody is sitting on this screen, and the honest
     answer then is that it has closed rather than a live box that gets refused
     when they press send. */
  useFocusEffect(useCallback(() => { load(); }, [load]));

  const owing = Number(fin?.outstanding || 0);
  const pct = Number(fin?.cardSurchargePct || 0);
  const charged = Number(fin?.totalToCharge || owing);

  const sendReview = async () => {
    setRevError(null);
    const text = submission.trim();
    if (!ground) { setRevError('Choose what you are asking the council to look at again.'); return; }
    if (!text) { setRevError('Write what you would like the council to consider.'); return; }
    setRevBusy(true);
    try {
      const r = await portal.requestPremisesReview(id, { ground, submission: text });
      setSubmission('');
      setRevSent(r.note);
      load();
    } catch (e: any) { setRevError(e?.message || 'That could not be sent. Please try again, or contact the council.'); }
    finally { setRevBusy(false); }
  };

  const pay = async () => {
    setCardError(null); setError(null);
    if (!(owing > 0)) { setCardError('There is nothing to pay on this premises.'); return; }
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
      const r = await portal.payPremises(id, {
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

  if (loading) return <Screen title="Premises" scroll={false}><Loading label="Loading…" /></Screen>;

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
          <Row label="Premises" value={receipt.premisesNumber} />
          <View style={styles.rule} />
          <Row label="Inspection fee" value={money(receipt.amount)} strong />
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

  if (!p || !fin) {
    return <Screen title="Premises"><Banner kind="error">{error || 'This premises could not be loaded.'}</Banner></Screen>;
  }

  const rated = p.stars !== null && p.stars !== undefined;
  const noGrade = rated && Number(p.stars) === 0;
  const openReview = (p.reviews || []).find((r) => !r.decidedAt) || null;

  return (
    <Screen title={p.tradingName}
      footer={owing > 0 && fin.canPay
        ? <Button title={busy ? 'Paying…' : `Pay ${money(charged)}`} onPress={pay} disabled={busy} />
        : p.canRequestReview && !revSent
          ? <Button title={revBusy ? 'Sending…' : 'Ask the council to review the score'} onPress={sendReview} disabled={revBusy} />
          : undefined}>
      <Banner kind="error">{error}</Banner>

      <View style={styles.head}>
        <Text style={styles.title}>{p.tradingName}</Text>
        <StatusPill
          label={p.status === 'closed' ? 'Closed'
            : !p.inRatingScheme ? 'Not rated'
            : !rated ? 'Not yet rated'
            : noGrade ? (p.ratingBand || 'No grade')
            : (p.ratingBand || `${p.stars} stars`)}
          color={p.status === 'closed' || !p.inRatingScheme || !rated ? colors.textDim
            : noGrade ? colors.danger : colors.success} />
      </View>
      <Text style={styles.meta}>
        {p.premisesNumber}
        {p.address ? ` · ${p.address}` : ''}
        {p.schemeName ? ` · ${p.schemeName}` : ''}
      </Text>

      {/* ---- THE RATING, AND WHAT CAN BE DONE ABOUT IT ------------------- */}
      {rated && Number(p.stars) > 0 && (
        <View style={styles.calloutGood}>
          <Text style={styles.stars}>{'★'.repeat(Number(p.stars))}</Text>
          <Text style={styles.calloutTitle}>{p.stars} stars · {p.ratingBand}</Text>
          <Text style={styles.calloutBody}>
            Given at the inspection on {shortDate(p.ratedOn)}.
            {p.certificateIssued ? ` ${p.certificateNote || ''}` : ' A certificate has not been issued yet.'}
          </Text>
        </View>
      )}
      {noGrade && (
        <View style={styles.callout}>
          <Text style={styles.calloutTitle}>{p.ratingBand || 'No grade'}</Text>
          <Text style={styles.calloutBody}>
            The inspection on {shortDate(p.ratedOn)} did not reach the pass mark, so no certificate is issued. That is
            the scheme's own rule: a premises below the mark gets no certificate at all rather than one saying it did
            badly. The findings are below, with what each one cost. The way to a certificate is the next inspection.
          </Text>
        </View>
      )}
      {p.canRequestReview && (
        <View style={styles.callout}>
          <Text style={styles.calloutTitle}>You can ask the council to look at this score again</Text>
          <Text style={styles.calloutBody}>
            You have until <Text style={styles.bold}>{shortDate(p.reviewClosesOn)}</Text>, which is
            {' '}{p.reviewWindowDays} days after the inspection. It is free, the council aims to answer within
            {' '}{p.reviewTargetDays} working days, and it will give you its reasons. The rating may be left alone,
            raised, or <Text style={styles.bold}>lowered</Text>.
          </Text>
        </View>
      )}
      {!p.canRequestReview && !!p.whyNotReview && !openReview && (
        <View style={styles.calloutQuiet}>
          <Text style={styles.calloutBody}>{p.whyNotReview}</Text>
        </View>
      )}
      {openReview && (
        <View style={styles.calloutQuiet}>
          <Text style={styles.calloutTitle}>Your review is with the council</Text>
          <Text style={styles.calloutBody}>
            Asked on {shortDate(openReview.requestedAt)} about {groundLabel(openReview.ground).toLowerCase()}. The
            council aims to answer within {p.reviewTargetDays} working days, with its reasons. The person who decides
            it is not the officer who carried out the inspection.
          </Text>
        </View>
      )}

      <Card>
        <Row label="Proprietor" value={p.proprietorName || '—'} />
        {p.abn ? <Row label="ABN" value={p.abn} /> : null}
        {p.nextDueOn ? <Row label="Next inspection due" value={shortDate(p.nextDueOn)} /> : null}
        {p.certificateIssuedAt ? <Row label="Certificate issued" value={shortDate(p.certificateIssuedAt)} /> : null}
        {p.inRatingScheme && (
          <Row label="The council may publish this rating"
            value={p.publishConsent
              ? 'Yes, you have agreed to it'
              : 'No, you have not agreed to it'} />
        )}
      </Card>
      {p.inRatingScheme && (
        <Text style={styles.hint}>
          Publication is something you agree with the council and an officer records, which is why there is no switch
          for it here. Contact the council if you want to change it.
        </Text>
      )}

      {/* ---- THE BOX ----------------------------------------------------- */}
      {p.canRequestReview && !revSent && (
        <>
          <Text style={styles.sectionHead}>ASK FOR A REVIEW OF THE SCORE</Text>
          <FieldLabel>What are you asking the council to look at again</FieldLabel>
          <Select title="What are you asking the council to look at again"
            value={ground} options={GROUNDS} onChange={setGround} />
          <View style={styles.spacer3} />
          <FieldLabel>What you would like the council to consider</FieldLabel>
          <TextInput accessibilityLabel="What you would like the council to consider"
            value={submission} onChangeText={setSubmission} multiline
            placeholder="For example: the fridge was being defrosted and was not in use, and here is the maintenance record for it"
            placeholderTextColor={colors.textDim} style={styles.textarea} />
          <Text style={styles.hint}>
            This goes on the council's file as a formal request, and the council's reasons will answer what you have
            written. Be specific about which finding you mean: the list below has each one with its points.
          </Text>
        </>
      )}
      {revSent && (
        <>
          <Text style={styles.sectionHead}>REQUEST SENT</Text>
          <Card><Text style={styles.body}>{revSent}</Text></Card>
        </>
      )}

      {/* ---- THE INSPECTIONS AND WHAT WAS FOUND ------------------------- */}
      <Text style={styles.sectionHead}>INSPECTIONS</Text>
      {(p.inspections || []).length === 0 && (
        <Card><Text style={styles.body}>The council has not recorded an inspection of this premises yet.</Text></Card>
      )}
      {(p.inspections || []).map((i) => (
        <Card key={i.id}>
          <View style={styles.head}>
            <Text style={styles.label}>{VISIT[i.kind] || i.kind} · {shortDate(i.inspectedOn)}</Text>
            {i.stars !== null && i.stars !== undefined && (
              <StatusPill label={Number(i.stars) === 0 ? (i.ratingBand || 'No grade') : `${i.stars} stars`}
                color={Number(i.stars) === 0 ? colors.danger : colors.success} />
            )}
          </View>
          <Text style={styles.hint}>
            {i.inspectionNumber}
            {i.announced ? ' · you were told in advance' : ' · unannounced'}
            {i.ratingSupersededAt ? ' · replaced by a later inspection' : ''}
          </Text>
          {i.detail ? <Text style={styles.body}>{i.detail}</Text> : null}
          <View style={styles.rule} />
          {i.findings.length === 0
            ? <Text style={[styles.body, styles.success]}>
                Nothing was found against the premises at this visit.
              </Text>
            : <>
                <Row label="Points" value={String(i.points)} strong bad={i.criticalFailure} />
                {i.criticalFailure && (
                  <Text style={[styles.hint, styles.danger]}>
                    One of these findings was a critical failure, which means no grade whatever the points add up to.
                  </Text>
                )}
                {i.findings.map((f, n) => (
                  <View key={n} style={styles.finding}>
                    <Text style={[styles.points, f.isCritical && styles.danger]}>{f.points}</Text>
                    <View style={styles.fill}>
                      <Text style={styles.findingArea}>{AREA[f.areaCode] || f.areaCode}</Text>
                      <Text style={styles.body}>{f.detail}</Text>
                      {f.isCritical ? <Text style={[styles.hint, styles.danger]}>Critical failure</Text> : null}
                      {f.rectifyBy && !f.rectifiedOn
                        ? <Text style={styles.hint}>To be put right by {shortDate(f.rectifyBy)}</Text> : null}
                      {f.rectifiedOn
                        ? <Text style={[styles.hint, styles.success]}>
                            Recorded as put right on {shortDate(f.rectifiedOn)}. The score for this inspection does not
                            change: it records what was found on the day.
                          </Text> : null}
                    </View>
                  </View>
                ))}
              </>}
        </Card>
      ))}

      {/* ---- REVIEWS ALREADY DECIDED ------------------------------------ */}
      {(p.reviews || []).filter((r) => r.decidedAt).length > 0 && (
        <>
          <Text style={styles.sectionHead}>REVIEWS YOU HAVE ASKED FOR</Text>
          {(p.reviews || []).filter((r) => r.decidedAt).map((r) => (
            <Card key={r.id}>
              <Text style={styles.label}>{groundLabel(r.ground)} · asked {shortDate(r.requestedAt)}</Text>
              <Text style={styles.body}>{r.submission}</Text>
              <View style={styles.rule} />
              <Text style={[styles.label, { color: r.outcome === 'decreased' ? colors.danger : colors.success }]}>
                {OUTCOME[r.outcome || ''] || 'Decided'}
                {r.outcome && r.outcome !== 'no_change' && r.newStars !== null && r.newStars !== undefined
                  ? ` to ${Number(r.newStars) === 0 ? 'no grade' : `${r.newStars} stars`}` : ''}
                {` · ${shortDate(r.decidedAt)}`}
              </Text>
              <Text style={styles.body}>{r.reasons}</Text>
            </Card>
          ))}
        </>
      )}

      {/* ---- WHAT IS OWED ----------------------------------------------- */}
      {fin.lines.length > 0 && (
        <>
          <Text style={styles.sectionHead}>INSPECTION FEES</Text>
          {fin.lines.map((l) => (
            <Card key={l.feeChargeId}>
              <Row label={VISIT[l.kind] || l.kind} value={money(l.amount)} strong />
              <Text style={styles.hint}>
                {l.inspectionNumber}
                {l.chargeNumber ? ` · invoice ${l.chargeNumber}` : ''}
                {Number(l.outstanding) > 0 ? ` · ${money(l.outstanding)} outstanding` : ' · paid'}
              </Text>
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
            <Row label="Inspection fees" value={money(owing)} />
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
      {!fin.canPay && !!fin.whyNot && fin.lines.length > 0 && (
        <Text style={styles.hint}>{fin.whyNot}</Text>
      )}

      <Explainer summary="How the score works">
        <Text style={styles.body}>
          The score is worked out from what the officer found, not typed in. Each finding carries points, the points
          are added up, and the total falls into one of the council's bands. A single finding the council treats as a
          critical failure puts the premises on no grade whatever the total comes to, which is why a premises with very
          few points can still have no grade.
        </Text>
        <Text style={styles.hint}>
          A certificate has no expiry date. It stays in the window until the next inspection that produces a rating,
          and that inspection replaces it. Putting a finding right is recorded and does not change the score for an
          inspection that has already happened: the score says what was found on the day, and the way to a better one
          is the next visit.
        </Text>
        <Text style={styles.hint}>
          If the window to ask for a free review has closed, you can ask the council for a rating review inspection
          instead. You pay for that one, it is unannounced, and the rating may go down as well as up.
        </Text>
      </Explainer>

      {/* Banners rendered unconditionally, so each is a live region that exists
          before the text inside it does: somebody using a screen reader who
          presses a button and hears nothing has no way to know it failed. */}
      <Banner kind="error">{revError || ''}</Banner>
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
  label: { ...(type.label as any), color: colors.textDim, marginBottom: 2, flexShrink: 1 },
  body: { color: colors.text, fontSize: fs(13.5), lineHeight: 20 },
  bold: { fontWeight: '700' },
  stars: { color: colors.success, fontSize: fs(24), letterSpacing: 2 },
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
  finding: { flexDirection: 'row', gap: spacing(3), paddingVertical: spacing(2), borderTopWidth: 1, borderTopColor: colors.line },
  findingArea: { ...(type.label as any), color: colors.textDim, marginBottom: 2 },
  points: { width: 34, fontSize: fs(16), fontWeight: '700', color: colors.text, textAlign: 'right' },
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
  spacer3: { height: spacing(3) },
  success: { color: colors.success },
  danger: { color: colors.danger },
  fill: { flex: 1 },
  onBrand: { color: colors.onBrand },
  inputCentre: { textAlign: 'center' },
  dangerBold: { color: colors.danger, fontWeight: '700' },
}));
