import React, { useCallback, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, spacing, type, makeStyles, fs } from '../theme';
import { Screen } from '../components/Screen';
import { Banner, Button, Card, Field, Loading, SectionTitle } from '../components/ui';
import { useHostedCardEntry } from '../components/HostedCheckout';
import { portal } from '../api/portal';
import { money, shortDate } from '../util/format';
import type { ResidentAccountFees, ResidentAccountReceipt } from '../api/types';
import type { AppScreenProps } from '../navigation/types';

/**
 * Paying a sundry account by card.
 *
 * ---- THE ONE PLACE IN THIS APP WHERE A PART PAYMENT IS ALLOWED ------------
 * Everywhere else a card payment is the whole of a fee, because a fee is a thing
 * you have either paid for or not. A sundry account is a running balance, and
 * somebody paying what they can afford today is somebody paying. Refusing it
 * because it is not the lot is how a council turns a part payment into no
 * payment, so the amount is editable and the default is everything.
 *
 * ---- AN INVOICE UNDER QUERY IS NOT OFFERED, AND IS NOT HIDDEN -------------
 * It is listed and marked. Asking somebody to pay the invoice they have just
 * queried is the council not having read its own screen; hiding it would leave
 * them wondering where it went.
 *
 * ---- AND IT MOVES THEIR ARRANGEMENT -------------------------------------
 * The receipt goes through the council's ledger, which allocates it oldest-first
 * and advances any live arrangement by whole instalments. So a debtor who pays
 * an instalment here does not get a recovery notice next week, and the
 * confirmation tells them when the next one falls due.
 */

const cardExpired = (mm: string, yy: string) => {
  const m = Number(mm); const y = 2000 + Number(yy);
  if (!Number.isFinite(m) || !Number.isFinite(y)) return false;
  const now = new Date();
  const end = new Date(y, m, 0, 23, 59, 59);
  return end.getTime() < now.getTime();
};

export function PayMyAccountScreen({ route, navigation }: AppScreenProps<'PayMyAccount'>) {
  const styles = useStyles();
  const { debtorId, accountName } = route.params;
  /* 26 November testing: one invoice, paid on its own. */
  const invoiceId: string | undefined = (route.params as any)?.invoiceId;
  const hosted = useHostedCardEntry();
  const [d, setD] = useState<ResidentAccountFees | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<ResidentAccountReceipt | null>(null);
  const [amount, setAmount] = useState('');
  const [card, setCard] = useState({ number: '', mm: '', yy: '', cvv: '', holder: '' });
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setError(null);
      const r = await portal.myAccountFees(debtorId);
      setD(r);
      const one = invoiceId ? r.lines.find((l: any) => l.invoiceId === invoiceId) : null;
      const owe = one ? Number(one.outstanding) : r.outstanding;
      setAmount(owe > 0 ? String(owe.toFixed(2)) : '');
    } catch (e: any) { setError(e?.message || 'Could not load this account.'); }
  }, [debtorId]);
  useFocusEffect(useCallback(() => { if (!receipt) load(); }, [load, receipt]));

  async function pay() {
    if (!d) return;
    const asked = Number(amount);
    if (!Number.isFinite(asked) || asked <= 0) { setError('Enter the amount you want to pay.'); return; }
    const oneLine: any = invoiceId ? d.lines.find((l: any) => l.invoiceId === invoiceId) : null;
    const limit = oneLine ? Number(oneLine.outstanding) : d.outstanding;
    if (asked > limit + 0.005) {
      setError(oneLine ? `The amount outstanding on invoice ${oneLine.invoiceNumber} is ${money(limit)}.` : `The amount outstanding on this account is ${money(d.outstanding)}.`); return;
    }
    const digits = card.number.replace(/\D/g, '');
    if (!hosted) {
      if (digits.length < 12) { setError('Enter a valid card number.'); return; }
      if (!/^\d{1,2}$/.test(card.mm.trim()) || Number(card.mm) < 1 || Number(card.mm) > 12) {
        setError('Enter a valid expiry month (01-12).'); return;
      }
      if (!/^\d{2}$/.test(card.yy.trim())) { setError('Enter the expiry year (YY).'); return; }
      if (cardExpired(card.mm, card.yy)) {
        setError('That expiry date has passed. Check the month and year, or use another card.'); return;
      }
      if (!/^\d{3,4}$/.test(card.cvv.trim())) { setError('Enter the 3-4 digit card security number (CVN).'); return; }
    }
    setBusy(true); setError(null);
    try {
      const r = await portal.payMyAccount(debtorId, {
        amount: asked, ...(invoiceId ? { invoiceId } : {}),
        ...(hosted ? { hosted: true } : {
          cardNumber: digits, cvn: card.cvv.trim(),
          expiryMonth: card.mm.trim(), expiryYear: card.yy.trim(),
          cardHolder: card.holder.trim() || undefined,
        }),
      });
      setReceipt(r);
      setCard({ number: '', mm: '', yy: '', cvv: '', holder: '' });
    } catch (e: any) { setError(e?.message || 'The payment could not be taken.'); }
    finally { setBusy(false); }
  }

  if (receipt) {
    return (
      <Screen title="Paid">
        <Card>
          <Text style={styles.name}>{money(receipt.amount)} paid</Text>
          <Text style={styles.meta}>Receipt {receipt.receiptNumber} · account {receipt.debtorNumber}</Text>
          <View style={styles.rule} />
          {Number(receipt.surcharge) > 0 && (
            <Row label="Card surcharge" value={money(receipt.surcharge)} />
          )}
          <Row label="Charged to your card" value={money(receipt.charged)} />
          {receipt.cardLast4 ? <Row label="Card" value={`${receipt.cardType || 'card'} ending ${receipt.cardLast4}`} /> : null}
          <View style={styles.calloutGood}>
            <Text style={styles.calloutBody}>{receipt.note}</Text>
          </View>
        </Card>
        <Button title="Back to my invoices" onPress={() => navigation.navigate('MyInvoices')} />
      </Screen>
    );
  }

  if (!d) {
    return (
      <Screen title="Pay my account" scroll={false}>
        <Banner kind="error">{error}</Banner>
        {!error && <Loading label="Loading…" />}
      </Screen>
    );
  }

  const queried = d.lines.filter((l) => l.underQuery);

  return (
    <Screen title="Pay my account">
      <Banner kind="error">{error}</Banner>
      <Card>
        <Text style={styles.name}>{accountName || d.accountName}</Text>
        <Text style={styles.meta}>Account {d.debtorNumber}</Text>
        <View style={styles.rule} />
        {invoiceId && (d.lines as any[]).find((l) => l.invoiceId === invoiceId)
          ? <Row label={`Invoice ${(d.lines as any[]).find((l) => l.invoiceId === invoiceId).invoiceNumber}`} value={money(Number((d.lines as any[]).find((l) => l.invoiceId === invoiceId).outstanding))} />
          : <Row label="To pay" value={money(d.outstanding)} />}
        {Number(d.cardSurchargePct) > 0 && (
          <Row label="Card surcharge" value={`${d.cardSurchargePct}% of what you pay`} />
        )}
      </Card>

      {!d.canPay && (
        <View style={styles.calloutQuiet}><Text style={styles.calloutBody}>{d.whyNot}</Text></View>
      )}

      {!invoiceId && queried.length > 0 && (
        <View style={styles.calloutQuiet}>
          <Text style={styles.calloutTitle}>
            {queried.length === 1 ? 'One invoice is not included' : `${queried.length} invoices are not included`}
          </Text>
          <Text style={styles.calloutBody}>
            {queried.map((l) => l.invoiceNumber).join(', ')} {queried.length === 1 ? 'is' : 'are'} with the council
            because you have asked about {queried.length === 1 ? 'it' : 'them'}. The council will not chase
            {' '}{queried.length === 1 ? 'it' : 'them'} until it has answered you, so {queried.length === 1 ? 'it is' : 'they are'}
            {' '}left out of the amount above.
          </Text>
        </View>
      )}

      {d.canPay && (
        <>
          <SectionTitle>How much</SectionTitle>
          <Card>
            <Field label="Amount to pay" keyboardType="decimal-pad" value={amount} onChangeText={setAmount} />
            <View style={styles.calloutQuiet}>
              {invoiceId ? (
                <Text style={styles.calloutBody}>
                  You can pay part of it. What you pay goes against <Text style={styles.strong}>this invoice only</Text>.
                </Text>
              ) : (
                <Text style={styles.calloutBody}>
                  You can pay part of it. The council allocates what you pay to your <Text style={styles.strong}>oldest
                  invoices first</Text>, and anything left over sits on your account against the next one.
                </Text>
              )}
            </View>
          </Card>

          <SectionTitle>What you are paying</SectionTitle>
          {d.lines.filter((l) => !l.underQuery && (!invoiceId || l.invoiceId === invoiceId)).map((l) => (
            <Card key={l.invoiceId}>
              <Row label={l.invoiceNumber} value={money(l.outstanding)} />
              <Text style={styles.meta}>Due {shortDate(l.dueDate)}</Text>
            </Card>
          ))}

          {!hosted && <SectionTitle>Your card</SectionTitle>}
          <Card>
            {hosted ? (
              <View style={styles.calloutQuiet}>
                <Text style={styles.calloutBody}>
                  Your card is entered on the bank's own secure page, which opens when you pay. Your card details are never sent to the council.
                </Text>
              </View>
            ) : (
              <>
                <Field label="Card number" keyboardType="number-pad" value={card.number}
                  onChangeText={(t: string) => setCard((s) => ({ ...s, number: t }))} />
                <View style={styles.cardRow}>
                  <View style={styles.cardCell}>
                    <Field label="Month (MM)" keyboardType="number-pad" value={card.mm}
                      onChangeText={(t: string) => setCard((s) => ({ ...s, mm: t }))} />
                  </View>
                  <View style={styles.cardCell}>
                    <Field label="Year (YY)" keyboardType="number-pad" value={card.yy}
                      onChangeText={(t: string) => setCard((s) => ({ ...s, yy: t }))} />
                  </View>
                  <View style={styles.cardCell}>
                    <Field label="CVN" keyboardType="number-pad" value={card.cvv}
                      onChangeText={(t: string) => setCard((s) => ({ ...s, cvv: t }))} />
                  </View>
                </View>
                <Field label="Name on the card" value={card.holder}
                  onChangeText={(t: string) => setCard((s) => ({ ...s, holder: t }))} />
              </>
            )}
            <Button title={busy ? 'Paying…' : `Pay ${money(Number(amount) || 0)}`} onPress={pay} disabled={busy} />
          </Card>
        </>
      )}
    </Screen>
  );
}

function Row({ label, value, bad }: { label: string; value: any; bad?: boolean }) {
  const styles = useStyles();
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={[styles.rowValue, bad && styles.dangerBold]}>{value ?? '—'}</Text>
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
  calloutGood: { backgroundColor: colors.successBg, borderRadius: radius.md, padding: spacing(3), marginTop: spacing(2) },
  calloutTitle: { ...(type.label as any), color: colors.text, fontWeight: '700', marginBottom: 4 },
  calloutBody: { color: colors.text, fontSize: fs(13.5), lineHeight: 20 },
  cardRow: { flexDirection: 'row', gap: spacing(2) },
  cardCell: { flex: 1 },
  /* moved from inline styles (Styling R3) */
  dangerBold: { color: colors.danger, fontWeight: '700' },
}));
