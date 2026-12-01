import React, { useCallback, useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '../components/icons';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, spacing, statusPill, tint, type, makeStyles, status, fs } from '../theme';
import { Banner, Button, Loading } from '../components/ui';
import { ContactCouncilButton } from '../components/ContactLink';
import { useHostedCardEntry } from '../components/HostedCheckout';
import { Screen } from '../components/Screen';
import { portal } from '../api/portal';
import { VenueBookingDetail } from '../api/types';
import { money } from '../util/venue';
import type { AppScreenProps } from '../navigation/types';

const dt = (v?: string | null) => v ? new Date(v).toLocaleString('en-AU', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';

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
 * (Pay My Rates carries the same function for the same reason. The shared card
 * helpers live in util/venue.ts, which this change does not touch; the two
 * copies are one line each and are checked against the same rule.)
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

export function VenueBookingDetailScreen({ route, navigation }: AppScreenProps<'VenueBookingDetail'>) {
  const styles = useStyles();
  const { id, reference } = route.params;
  const hosted = useHostedCardEntry();
  const [b, setB] = useState<VenueBookingDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [paying, setPaying] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [busy, setBusy] = useState(false);
  const [cardError, setCardError] = useState<string | null>(null);
  // card entry (the number/CVN reach the gateway to be charged; only the card
  // type + last 4 are ever stored)
  const [card, setCard] = useState({ number: '', mm: '', yy: '', cvv: '', holder: '' });

  const load = useCallback(async () => {
    try { setError(null); setB(await portal.venueBooking(id)); }
    catch (e: any) { setError(e?.message || 'Could not load this booking.'); }
  }, [id]);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  const awaitingPayment = !!b && ['approved', 'confirmed'].includes(String(b.status)) && Number(b?.finance?.outstanding || 0) > 0.005;
  const pill = b ? (awaitingPayment ? { label: 'AWAITING PAYMENT', bg: tint.orange.bg, fg: tint.orange.fg } : statusPill({ status: b.status })) : null;
  const inv = b?.finance?.invoice;
  const extraInv = b?.finance?.extraInvoice;
  /* A date in a series pays the whole series (crm-2026-11-05d): what was
     quoted at booking was every date, so what is owed and paid here is every
     date too. */
  const series = (b as any)?.series || null;
  const payingSeries = !!series && !!series.canPay && Number(series.outstanding) > 0.005;
  const canPay = payingSeries || !!b?.finance?.canPay;
  // What is actually owed, across the hire invoice AND any later amendment
  // invoice. Reading the balance off the primary invoice alone showed $0.00 next
  // to a Pay button whenever the amendment was the thing outstanding.
  const owed = payingSeries ? Number(series.outstanding) : b?.finance?.outstanding != null
    ? Number(b.finance.outstanding)
    : Number(inv?.balance || 0) + Number(extraInv?.balance || 0);

  // The council's card surcharge, as a percentage. The server adds it when the
  // card is actually charged, so a button reading "Pay $281.35" was quoting a
  // figure the bank statement then disagreed with — and a fee that first
  // appears on the receipt is a fee nobody agreed to. It is disclosed here in
  // exactly the shape Pay My Rates uses (amount, surcharge, total charged),
  // because two screens that take a card should not explain the same fee two
  // different ways.
  //
  // `?? 0` covers a server that isn't returning it yet: no surcharge line, and
  // a total identical to the amount owed — which is what the screen showed
  // before — rather than a crash or a total invented from a missing rate.
  const pct = Number((b as any)?.cardSurchargePct ?? (b as any)?.finance?.cardSurchargePct ?? 0);
  const surcharge = pct > 0 && owed > 0 ? Math.round(owed * pct) / 100 : 0;
  const charged = Math.round((owed + surcharge) * 100) / 100;

  const cardType = (num: string): string => {
    const n = num.replace(/\D/g, '');
    if (/^4/.test(n)) return 'Visa';
    if (/^(5[1-5]|2[2-7])/.test(n)) return 'Mastercard';
    if (/^3[47]/.test(n)) return 'Amex';
    if (/^3(0[0-5]|[68])/.test(n)) return 'Diners';
    return '';
  };

  const startPay = () => { setMsg(null); setCardError(null); setCard((c) => ({ ...c, holder: c.holder || b?.contactName || '' })); setPaying(true); };

  const pay = async () => {
    const digits = card.number.replace(/\D/g, '');
    if (!hosted) {
      if (digits.length < 12) { setCardError('Enter a valid card number.'); return; }
      if (!/^\d{1,2}$/.test(card.mm.trim()) || Number(card.mm) < 1 || Number(card.mm) > 12) { setCardError('Enter a valid expiry month (01–12).'); return; }
      if (!/^\d{2}$/.test(card.yy.trim())) { setCardError('Enter the expiry year (YY).'); return; }
      // An expiry already in the past, checked HERE so the person is told before
      // their card is touched. The form only ever checked that the year was two
      // digits, so a mistyped year, or a card that genuinely ran out last month,
      // went to the gateway and came back as a bare decline with nothing pointing
      // at the field that caused it.
      if (cardExpired(card.mm, card.yy)) { setCardError('That expiry date has passed. Check the month and year, or use another card.'); return; }
      if (!/^\d{3,4}$/.test(card.cvv.trim())) { setCardError('Enter the 3–4 digit card security number (CVN).'); return; }
    }
    setCardError(null); setError(null); setBusy(true);
    try {
      // The card details go to the BPOINT gateway (via our secure API) to be
      // charged; only the card type + last 4 are ever stored on the receipt.
      await portal.payVenueBooking(id, hosted ? { hosted: true } : { cardNumber: digits, cvn: card.cvv.trim(), expiryMonth: card.mm.trim(), expiryYear: card.yy.trim(), cardHolder: card.holder.trim() || undefined });
      setPaying(false); setCard({ number: '', mm: '', yy: '', cvv: '', holder: '' });
      setMsg('Payment received — thank you. Your booking is paid.');
      await load();
    } catch (e: any) { setCardError(e?.message || 'Your card was declined. Please check the details and try again.'); }
    finally { setBusy(false); }
  };

  // Turn a provisional hold into a real booking. Until this existed a resident could
  // place a hold in the app and then had no way to act on it but to ring the council
  // — and the hold quietly lapsed while they waited.
  const confirmHold = async () => {
    setBusy(true); setError(null); setMsg(null);
    try { await portal.confirmVenueHold(id); setMsg('Your hold is now a booking.'); await load(); }
    catch (e: any) { setError(e?.message || 'Could not confirm this hold.'); }
    finally { setBusy(false); }
  };

  const doCancel = async () => {
    setBusy(true); setError(null);
    try { await portal.cancelVenueBooking(id); setConfirmCancel(false); setMsg('Booking cancelled.'); await load(); }
    catch (e: any) { setError(e?.message || 'Could not cancel the booking.'); }
    finally { setBusy(false); }
  };

  if (!b) return <Screen title={`Booking ${reference || ''}`} scroll={false}><><Banner kind="error">{error}</Banner>{!error && <Loading label="Loading…" />}</></Screen>;

  const cancellable = ['requested', 'approved', 'confirmed', 'tentative'].includes(b.status);

  return (
    <Screen title={`Booking ${b.bookingNumber}`}>
      <Banner kind="error">{error}</Banner>
      <Banner kind="success">{msg}</Banner>

      <View style={styles.headRow}>
        <Text style={styles.venue}>{b.venue}</Text>
        {pill && <View style={[styles.pill, { backgroundColor: pill.bg }]}><Text style={[styles.pillText, { color: pill.fg }]}>{pill.label}</Text></View>}
      </View>
      {!!b.eventName && <Text style={styles.event}>{b.eventName}</Text>}
      {b.seriesId && <View style={styles.seriesBadge}><Ionicons name="repeat" size={12} color={tint.teal.fg} /><Text style={styles.seriesText}>Part of a repeating series{series ? ` of ${series.count} dates` : ''}</Text></View>}

      <View style={styles.divider} />
      <Row label="From" value={dt(b.startAt)} />
      <Row label="To" value={dt(b.endAt)} />
      <Row label="Hire fee" value={money(b.hireFee)} />
      {b.bondAmount != null && Number(b.bondAmount) > 0 && <Row label="Bond (refundable)" value={money(b.bondAmount)} />}

      {inv && (
        <View style={styles.feeBox}>
          <Row label="Invoice" value={inv.invoiceNumber} />
          <Row label="Total" value={money(inv.total)} />
          <Row label="Paid" value={money(inv.paid)} />
          <Row label="Balance" value={money(inv.balance)} strong />
        </View>
      )}

      {/* A booking whose price changed after it was paid carries a second,
          supplementary invoice. It is shown in full rather than folded into the
          first: the hirer is entitled to see that a further amount was raised,
          and what it came to. */}
      {extraInv && extraInv.status !== 'cancelled' && (
        <View style={styles.feeBox}>
          <Row label="Additional invoice" value={extraInv.invoiceNumber} />
          <Row label="Total" value={money(extraInv.total)} />
          <Row label="Paid" value={money(extraInv.paid)} />
          <Row label="Balance" value={money(extraInv.balance)} strong />
        </View>
      )}
      {extraInv && extraInv.status !== 'cancelled' && (
        <View style={styles.feeBox}><Row label="Total outstanding" value={money(owed)} strong /></View>
      )}

      {/* Every date in the series, with its own time, hours and fee, and the
          series added up. */}
      {series && (
        <View style={styles.feeBox}>
          <Text style={styles.seriesHead}>The whole series ({series.seriesNumber})</Text>
          {(series.occurrences || []).map((o: any) => (
            <View key={o.id} style={styles.occRow}>
              <Text style={[styles.occWhen, !o.live && styles.textDim]}>{o.seriesSeq}. {dt(o.startAt)} to {new Date(o.endAt).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' }).toLowerCase()}</Text>
              <Text style={[styles.occFee, !o.live && styles.textDim]}>{o.live ? money(o.dateFee ?? o.total) : 'Cancelled'}</Text>
            </View>
          ))}
          {Number(series.oneOffFees) > 0 && <Row label="One-off fees (application, insurance)" value={money(series.oneOffFees)} />}
          <Row label="Hours" value={`${series.count} × ${series.hoursEach} = ${series.hours}`} />
          <Row label="Fees for the series" value={money(series.total)} />
          <Row label="Still to pay" value={money(series.outstanding)} strong />
        </View>
      )}

      {/* The sentence that used to be here, "Waiting for the council to approve
          this booking", was written in this file and rendered on any requested
          booking with no invoice. It has moved to the server (the booking's own
          `payClosedReason`, below), because only the server knows which of the
          council's two processes this venue runs: a booking that is still a
          request because the council approves bookings first needs one sentence,
          and one that is a request on a pay-now council needs a different one.
          Two banners saying almost the same thing is worse than either. */}

      {/* A hold is only a hold until the resident confirms it, and it lapses on its
          own if they don't. Both facts belong on the screen, with the button. */}
      {b.status === 'tentative' && (
        <View style={styles.top3}>
          <Banner kind="info">
            This slot is being held for you{b.holdExpiresAt ? ` until ${dt(b.holdExpiresAt)}` : ''}. Confirm it to turn the hold into a booking — otherwise the slot is released.
          </Banner>
          <Button title="Confirm this booking" onPress={confirmHold} busy={busy} style={styles.top3} />
        </View>
      )}

      {/* The council's decision, in the hirer's hands. A booking that says only
          "Declined" sends the person to the phone to ask what the file already
          says. Conditions matter just as much: an approval the hirer has to meet
          terms on is not an approval until they've read the terms. */}
      {!!b.conditions && (
        <View style={styles.top3}><Banner kind="info">Conditions of hire: {b.conditions}</Banner></View>
      )}
      {b.status === 'declined' && (
        <View style={styles.top3}>
          <Banner kind="error">{b.decisionNotes ? `Declined: ${b.decisionNotes}` : 'This booking was declined. Contact the council if you’d like to know more.'}</Banner>
          {/* A declined booking with no reason on it is the one case in this
              screen where asking the council is the only thing left to do. */}
          <ContactCouncilButton />
        </View>
      )}
      {b.status === 'cancelled' && (
        <View style={styles.top3}>
          <Banner kind="info">{b.cancelReason ? `Cancelled: ${b.cancelReason}` : 'This booking was cancelled.'}</Banner>
        </View>
      )}

      {/* ---- WHY THERE IS NOTHING TO PAY YET -----------------------------
          On a council that approves bookings before taking money, this screen
          showed a hire fee and no way to pay it, with nothing saying whether
          that was the process or a fault. The sentence is the server's, out of
          the booking's own finance block, so it can name the council's process
          without this screen inferring it from a status. */}
      {!canPay && !!b.finance?.payClosedReason && (
        <View style={styles.top4}>
          <Banner kind="info">{b.finance.payClosedReason}</Banner>
        </View>
      )}

      {/* Pay */}
      {/* The button names the amount that will actually leave the card, not the
          invoice balance — the same thing the Pay My Rates footer does. */}
      {canPay && !paying && (
        <Button title={`Pay ${money(charged)}`} onPress={startPay} style={styles.top4} />
      )}
      {canPay && paying && (
        <View style={styles.payCard}>
          {!hosted && <Text style={styles.payHead}>Credit Card Details</Text>}
          {/* The amount, the council's surcharge and what the card is actually
              charged — above the card fields, so it is read before a card
              number is typed rather than discovered on the statement. This
              block used to be a single "Amount payable $281.35" with no mention
              of the surcharge the server then added on top. Its wording and
              layout are the ones Pay My Rates already uses, deliberately: two
              screens that take a card should not explain the same fee two
              different ways. */}
          <View style={styles.total}>
            <Row label={payingSeries ? `Fees outstanding for the ${series.count} dates` : "Booking fees outstanding"} value={money(owed)} />
            {pct > 0 && <Row label={`Card surcharge (${pct}%)`} value={money(surcharge)} />}
            <View style={styles.totalRule} />
            <Row label="Total charged to your card" value={money(charged)} strong />
          </View>
          {hosted ? (
            <Text style={styles.secure}><Ionicons name="lock-closed" size={11} color={colors.textDim} /> Your card is entered on the bank's own secure page, which opens when you pay. Your card details are never sent to the council.</Text>
          ) : (
            <>
              <View style={styles.brands}>
                {['VISA', 'MC', 'AMEX', 'Diners'].map((brand) => {
                  const want = brand === 'MC' ? 'Mastercard' : brand === 'VISA' ? 'Visa' : brand === 'AMEX' ? 'Amex' : 'Diners';
                  const active = cardType(card.number) === want;
                  return <View key={brand} style={[styles.brand, active && styles.brandOn]}><Text style={[styles.brandText, active && styles.onBrand]}>{brand}</Text></View>;
                })}
              </View>

              {/* A FieldRow caption and a <Text> caption both render as a <div> on
                  the web build, and nothing ties either to the box beside it, so
                  this card form announced as five unnamed edit boxes (WCAG 4.1.2,
                  3.3.2). Each name is the caption a sighted resident reads, word for
                  word. */}
              {/* The cc-* tokens, for the same reason as PayRatesScreen's:
                  autoComplete="on" permits autofill without saying what to fill,
                  so the browser filled nothing (WCAG 1.3.5). */}
              <FieldRow label="Card Holder Name">
                <TextInput accessibilityLabel="Card Holder Name" autoComplete="cc-name" value={card.holder} onChangeText={(v) => setCard((c) => ({ ...c, holder: v }))} placeholder="Name on card" placeholderTextColor={colors.textDim} style={styles.input} />
              </FieldRow>
              <FieldRow label="Card Number">
                <TextInput accessibilityLabel="Card Number" autoComplete="cc-number" value={card.number} onChangeText={(v) => setCard((c) => ({ ...c, number: v }))} placeholder="•••• •••• •••• ••••" placeholderTextColor={colors.textDim} keyboardType="number-pad" style={styles.input} />
              </FieldRow>
              <View style={styles.splitRow}>
                <View style={styles.thirdCell}>
                  <Text style={styles.ccLabel}>Expiry MM</Text>
                  <TextInput accessibilityLabel="Expiry MM" autoComplete="cc-exp-month" value={card.mm} onChangeText={(v) => setCard((c) => ({ ...c, mm: v.replace(/\D/g, '').slice(0, 2) }))} placeholder="MM" placeholderTextColor={colors.textDim} keyboardType="number-pad" style={[styles.input, styles.inputCentre]} />
                </View>
                <View style={styles.thirdCell}>
                  <Text style={styles.ccLabel}>Expiry YY</Text>
                  <TextInput accessibilityLabel="Expiry YY" autoComplete="cc-exp-year" value={card.yy} onChangeText={(v) => setCard((c) => ({ ...c, yy: v.replace(/\D/g, '').slice(0, 2) }))} placeholder="YY" placeholderTextColor={colors.textDim} keyboardType="number-pad" style={[styles.input, styles.inputCentre]} />
                </View>
                <View style={styles.thirdCellLast}>
                  <Text style={styles.ccLabel}>CVN</Text>
                  <TextInput accessibilityLabel="CVN" autoComplete="cc-csc" value={card.cvv} onChangeText={(v) => setCard((c) => ({ ...c, cvv: v.replace(/\D/g, '').slice(0, 4) }))} placeholder="•••" placeholderTextColor={colors.textDim} keyboardType="number-pad" secureTextEntry style={[styles.input, styles.inputCentre]} />
                </View>
              </View>

              <Text style={styles.secure}><Ionicons name="lock-closed" size={11} color={colors.textDim} /> Processed securely through BPOINT. Your full card number is never stored — only the card type and last 4 digits are kept on the receipt.</Text>
            </>
          )}
          {!!cardError && <View style={styles.cardErrorBox}><Text style={styles.cardErrorText}>{cardError}</Text></View>}
          <View style={styles.payButtons}>
            <Button title="Cancel" variant="ghost" onPress={() => { setPaying(false); setCardError(null); }} style={styles.buttonFillRight} />
            <Button title="Process Payment" onPress={pay} busy={busy} style={styles.flex1_4} />
          </View>
        </View>
      )}

      {!!(b.finance?.payments || []).length && (
        <>
          <Text style={styles.section}>PAYMENTS</Text>
          {b.finance!.payments!.map((p: any) => (
            <View key={p.id} style={styles.payRow}>
              <Text style={styles.payRowText}>{money(p.amount)} · {p.method}{p.cardLast4 ? ` ····${p.cardLast4}` : ''}</Text>
              <Text style={styles.payRowMeta}>{p.councilReceipt || p.status}</Text>
            </View>
          ))}
        </>
      )}

      {/* Fees breakdown */}
      {!paying && (
        <Button title="View fees" variant="ghost" onPress={() => navigation.navigate('VenueFees', { id: b.id, reference: b.bookingNumber })} style={styles.top5} />
      )}

      {/* Edit */}
      {cancellable && !paying && (
        <Button title="Edit booking" variant="ghost" onPress={() => navigation.navigate('EditVenueBooking', { id: b.id, reference: b.bookingNumber })} style={styles.top2} />
      )}

      {/* Cancel */}
      {cancellable && !confirmCancel && (
        <Button title="Cancel booking" variant="ghost" onPress={() => { setMsg(null); setConfirmCancel(true); }} style={styles.top2} />
      )}
      {confirmCancel && (
        <View style={styles.confirm}>
          <Text style={styles.confirmText}>Cancel booking {b.bookingNumber}? This can’t be undone{b.seriesId ? ' (this occurrence only)' : ''}.</Text>
          <View style={styles.rowGapTop}>
            <Button title="Keep booking" variant="ghost" onPress={() => setConfirmCancel(false)} style={styles.fill} />
            <Button title="Cancel it" onPress={doCancel} busy={busy} style={styles.fill} />
          </View>
        </View>
      )}
    </Screen>
  );
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  const styles = useStyles();
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={[styles.rowValue, strong && styles.brandBold]}>{value}</Text>
    </View>
  );
}

function FieldRow({ label, children }: { label: string; children: React.ReactNode }) {
  const styles = useStyles();
  return (
    <View style={styles.top2}>
      <Text style={styles.ccLabel}>{label}</Text>
      {children}
    </View>
  );
}

const useStyles = makeStyles(() => ({
  seriesHead: { color: colors.text, fontSize: fs(14), fontWeight: '700', marginBottom: spacing(2) },
  occRow: { flexDirection: 'row', justifyContent: 'space-between', gap: spacing(2), paddingVertical: 4, borderBottomWidth: 1, borderBottomColor: colors.line },
  occWhen: { flex: 1, color: colors.text, fontSize: fs(13) },
  occFee: { color: colors.text, fontSize: fs(13), fontWeight: '600' },
  headRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  venue: { ...type.h2, color: colors.brand, flex: 1 },
  event: { color: colors.text, fontSize: fs(15), marginTop: 4, fontWeight: '600' },
  seriesBadge: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 8, alignSelf: 'flex-start', backgroundColor: tint.teal.bg, borderRadius: radius.pill, paddingHorizontal: 9, paddingVertical: 3 },
  seriesText: { color: tint.teal.fg, fontSize: fs(12), fontWeight: '600' },
  pill: { borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 3 },
  pillText: { fontSize: fs(11), fontWeight: '600' },
  divider: { height: 1, backgroundColor: colors.line, marginVertical: spacing(3) },
  row: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 6, gap: 12 },
  rowLabel: { color: colors.textDim, fontSize: fs(13.5) },
  rowValue: { color: colors.text, fontSize: fs(13.5), fontWeight: '600', textAlign: 'right', flex: 1 },
  feeBox: { backgroundColor: colors.white, borderWidth: 1, borderColor: colors.line, borderRadius: radius.sm, padding: spacing(3), marginTop: spacing(3) },
  section: { ...type.label, color: colors.brand, letterSpacing: 0.6, marginTop: spacing(5), marginBottom: spacing(2) },
  payCard: { borderWidth: 1, borderColor: colors.line, borderRadius: radius.md, padding: spacing(4), marginTop: spacing(4), backgroundColor: colors.white },
  payHead: { ...type.h3, color: colors.brand, textAlign: 'center' },
  // The fee breakdown shown above the card fields (same shape as Pay My Rates).
  total: { backgroundColor: colors.bg, borderRadius: radius.md, padding: spacing(3), marginTop: spacing(2) },
  totalRule: { height: 1, backgroundColor: colors.line, marginVertical: spacing(2) },
  brands: { flexDirection: 'row', justifyContent: 'center', marginTop: spacing(3), marginBottom: spacing(1) },
  brand: { borderWidth: 1, borderColor: colors.line, borderRadius: 5, paddingHorizontal: 10, paddingVertical: 4, backgroundColor: colors.white, marginHorizontal: 3 },
  brandOn: { backgroundColor: colors.brand, borderColor: colors.brand },
  brandText: { color: colors.textDim, fontSize: fs(11), fontWeight: '800' },
  ccLabel: { color: colors.text, fontSize: fs(12.5), fontWeight: '700', marginBottom: 5 },
  input: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white, borderRadius: radius.sm, paddingHorizontal: 14, paddingVertical: 12, fontSize: fs(16), color: colors.text },
  splitRow: { flexDirection: 'row', marginTop: spacing(2) },
  thirdCell: { flex: 1, marginRight: spacing(2) },
  thirdCellLast: { flex: 1 },
  payButtons: { flexDirection: 'row', marginTop: spacing(3) },
  secure: { color: colors.textDim, fontSize: fs(11.5), marginTop: spacing(3), lineHeight: 16 },
  cardErrorBox: { backgroundColor: colors.dangerBg, borderWidth: 1, borderColor: colors.danger, borderRadius: radius.sm, paddingHorizontal: 12, paddingVertical: 9, marginTop: spacing(3) },
  cardErrorText: { color: colors.danger, fontSize: fs(13), fontWeight: '600' },
  payRow: { flexDirection: 'row', justifyContent: 'space-between', backgroundColor: colors.white, borderWidth: 1, borderColor: colors.line, borderRadius: radius.sm, padding: spacing(3), marginBottom: spacing(2) },
  payRowText: { color: colors.text, fontSize: fs(13.5), fontWeight: '600' },
  payRowMeta: { color: colors.textDim, fontSize: fs(12) },
  confirm: { borderWidth: 1, borderColor: colors.danger, borderRadius: radius.sm, padding: spacing(3), marginTop: spacing(4), backgroundColor: colors.dangerBg },
  confirmText: { color: colors.text, fontSize: fs(13.5), lineHeight: 19 },
  /* moved from inline styles (Styling R3) */
  textDim: { color: colors.textDim },
  top3: { marginTop: spacing(3) },
  top4: { marginTop: spacing(4) },
  onBrand: { color: colors.onBrand },
  inputCentre: { textAlign: 'center' },
  buttonFillRight: { flex: 1, marginRight: 10 },
  flex1_4: { flex: 1.4 },
  top5: { marginTop: spacing(5) },
  top2: { marginTop: spacing(2) },
  rowGapTop: { flexDirection: 'row', gap: 10, marginTop: spacing(2) },
  fill: { flex: 1 },
  brandBold: { fontWeight: '800', color: colors.brand },
}));
