import React, { useCallback, useRef, useState } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, spacing, type, makeStyles, fs } from '../theme';
import { Screen } from '../components/Screen';
import { Banner, Button, Card, EmptyState, Loading } from '../components/ui';
import { ContactCouncilButton } from '../components/ContactLink';
import { CheckRow, FieldLabel, Select } from '../components/inputs';
import { portal } from '../api/portal';
import { money, shortDate } from '../util/format';
import type { RateNotice, RatesLedger, RatesReceipt } from '../api/types';
import type { AppScreenProps } from '../navigation/types';

/* This screen used to carry its own date formatter, a private `when` that was
   `toLocaleDateString('en-AU', …)` copied out of util/format.ts. It agreed with
   the shared one, which is exactly why it was worth deleting: the app's own
   history is that the seven money formatters agreed too, right up until one of
   them was changed and the same balance began reading two ways on two screens.
   `shortDate` returns an empty string for a missing date where this wanted a
   dash, so the dash is applied here rather than pushed into the shared helper,
   where it would reach fifteen other screens that did not ask for it. */
const when = (v?: string | null) => shortDate(v) || '—';

/** Thousands separators, in Australian English, for a count of payments. */
const n = (v: number) => Number(v || 0).toLocaleString('en-AU');

/**
 * Payment history and account activity for the ratepayer's OWN accounts.
 *
 * Two things people ring the council about: "did my payment go through?" and
 * "why is my balance that number?". Both are answered here — the receipts they
 * have paid, and the account activity behind the balance (what was levied, what
 * was paid, what relief was granted). Everything is scoped server-side to the
 * signed-in ratepayer's assessments.
 *
 * Ledger wording is deliberately plain. A ratepayer is not reading a general
 * ledger, so `txn_type` values are translated ("Rates levied", "Payment
 * received") rather than shown raw.
 */
const LEDGER_LABEL: Record<string, string> = {
  levy: 'Rates levied',
  charge: 'Charge',
  payment: 'Payment received',
  interest: 'Interest charged',
  writeoff: 'Relief applied',
  adjustment: 'Adjustment',
  refund: 'Refund',
  transfer: 'Transfer',
  discount: 'Discount',
};

const NOTICE_LABEL: Record<string, string> = { annual: 'Annual rates notice', instalment: 'Instalment notice', supplementary: 'Interim rates notice', reminder: 'Reminder', final: 'Final notice' };

export function RatesHistoryScreen({ navigation }: AppScreenProps<'RatesHistory'>) {
  const styles = useStyles();
  /* The notices on the chosen account, as the council's notice supplier produced
     them, and whether this resident gets them by email or post (M06 WP01.27). */
  const [notices, setNotices] = useState<RateNotice[] | null>(null);
  const [delivery, setDelivery] = useState<{ byEmail: boolean; hasEmail: boolean } | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const [receipts, setReceipts] = useState<RatesReceipt[]>([]);
  const [accounts, setAccounts] = useState<any[]>([]);
  const [assessmentId, setAssessmentId] = useState<string | null>(null);
  const [ledger, setLedger] = useState<RatesLedger | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  /* ---------------------------------------------------------------------------
   * HOW MANY PAYMENTS THERE REALLY ARE, WHICH IS THREE STATES AND NOT TWO.
   *
   * The payments list is a PAGE now, so the screen has to know whether there is
   * anything behind it. `size` says what it knows:
   *
   *   an object   the count answered: 61 payments, 25 to a page.
   *   'unread'    the count was asked for and did not answer. There may still be
   *               older payments, because the page size is a property of the
   *               SERVER and applies whether or not the count came back. What is
   *               missing is only the number, so the button stays and the
   *               sentence leaves the figure out rather than guessing at it.
   *   null        not asked yet. Say nothing: a line that flickers on every load
   *               is a line people stop reading.
   *
   * The staff registers learned this the hard way - a failed count used to
   * silence the whole notice and put the register straight back to presenting a
   * page as the whole thing (see apps/web/src/CappedRegisterNotice.tsx). The same
   * mistake here would be worse, because a ratepayer has no filter box to be
   * suspicious about: the button would simply not be there.
   * ------------------------------------------------------------------------- */
  const [size, setSize] = useState<{ total: number; page: number } | 'unread' | null>(null);
  /** True once a Show earlier payments tap came back with nothing, which is the
   *  only way to know we are at the end when the count did not answer. */
  const [atEnd, setAtEnd] = useState(false);
  /** The LIST read failed, which is not the same as the COUNT read failing. The
   *  two are separate requests and either can break alone; if the count answered
   *  but the list did not, the screen holds a total with no rows under it, and
   *  "Showing your 0 most recent payments, of 61" beside a red banner is a
   *  sentence nobody should be shown. So neither the count line nor the button
   *  appears until there are rows for them to be about. */
  const [listFailed, setListFailed] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  // The chosen account is held in a ref as well as in state because `load` needs
  // to read it without depending on it. As a dependency it made every choice of
  // account rebuild `load`, which re-fired the focus effect, which reloaded the
  // whole screen and re-fetched the ledger the tap had already fetched — two
  // racing requests for the same thing on every tap of the picker.
  const chosenRef = useRef<string | null>(null);

  const load = useCallback(async () => {
    try {
      setError(null);
      setAtEnd(false);
      /* No `limit` is sent. The server's own page size is the one that decides
         what a page is, and the count hands that figure back for the sentence
         below, so there is no second copy of it in this app to drift. */
      const [rs, cnt, ass] = await Promise.all([
        portal.rateReceipts().catch(() => null),
        portal.rateReceiptsCount().catch(() => null),
        portal.assessments().catch(() => null),
      ]);
      /* A FAILED READ IS NOT AN EMPTY ACCOUNT, and until now both of these fell
         through to `[]`. The two sentences underneath, "No payments yet" and
         "We can't see a rates account linked to you yet", each guard on
         `!error`, exactly so that a failure says what happened instead; but
         nothing ever set `error`, because both catches swallowed the failure
         into an empty array and the outer catch could then never fire. So a
         council whose API was briefly unreachable told a ratepayer they had
         never paid it anything, which is the most alarming thing this screen is
         capable of saying. */
      const failed: string[] = [];
      setListFailed(rs === null);
      if (rs === null) failed.push('your payments');
      if (ass === null) failed.push('your account activity');
      setReceipts(rs || []);
      setAccounts(ass || []);
      setSize(cnt || 'unread');
      if (failed.length) {
        setError(`We couldn’t load ${failed.join(' or ')} just now, so what is on this screen is not a record of what you have paid. Please check your connection and try again in a moment.`);
      }
      // Keep the account the resident chose, unless it is no longer one of theirs.
      const stillMine = (ass || []).some((a: any) => a.id === chosenRef.current);
      const first = (stillMine ? chosenRef.current : null) || (ass || [])[0]?.id || null;
      chosenRef.current = first;
      setAssessmentId(first);
      setLedger(first ? await portal.ratesLedger(first).catch(() => null) : null);
      setNotices(first ? await portal.rateNotices(first).catch(() => null) : []);
      setDelivery(await portal.noticeDelivery().catch(() => null));
    } catch (e: any) { setError(e?.message || 'Could not load your payment history.'); }
    finally { setLoading(false); }
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  /* ---------------------------------------------------------------------------
   * WHAT A RATEPAYER DOES TO REACH AN OLDER RECEIPT.
   *
   * They press one button, and the payments before the ones on the page are
   * appended beneath them. Nothing is replaced and nothing scrolls away, because
   * somebody looking for last year's receipt is comparing it with the ones either
   * side of it.
   *
   * A date range and a per-account filter were the other two candidates and both
   * were rejected for the same reason: they ask the reader to know something
   * before they can look. Somebody hunting a receipt to give their accountant
   * knows roughly "a while ago", not the quarter, and a ratepayer with a farm
   * over four titles does not know which title the instalment was receipted
   * against. The account picker further down the screen already exists for
   * anybody who does want to narrow it to one account's activity.
   *
   * A failed tap goes to the error Banner at the top, which is a live region
   * mounted before the screen has anything to say. It has to: the resident asked
   * for something and did not get it, and nothing else on the page would change.
   * ------------------------------------------------------------------------- */
  const showEarlier = async () => {
    setLoadingMore(true);
    setError(null);
    try {
      const older = await portal.rateReceipts({ offset: receipts.length });
      if (!older || older.length === 0) setAtEnd(true);
      else setReceipts((cur) => cur.concat(older));
    } catch (e: any) {
      setError(`We couldn’t load your earlier payments just now. ${e?.message || 'Please try again in a moment.'}`);
    } finally { setLoadingMore(false); }
  };

  const counted = size && size !== 'unread' ? size : null;
  const countUnread = size === 'unread';
  /* Whether there is anything older to fetch. With a count, it is arithmetic.
     Without one, the page size still applied, so the honest answer is "possibly,
     and the only way to find out is to look", which is what the button does. */
  const more = listFailed || receipts.length === 0
    ? false
    : counted ? receipts.length < counted.total : countUnread && !atEnd;
  /* Everything is on the page AND there was more than one page of it, which is
     the only case where saying so is worth a line: a ratepayer with eleven
     payments and no button never needed telling that eleven is all of them. With
     no count, `atEnd` is only ever true because they pressed the button, so it
     carries the same meaning by itself. */
  const allShown = listFailed || receipts.length === 0
    ? false
    : counted
      ? receipts.length >= counted.total && counted.total > counted.page
      : atEnd;

  const pick = async (id: string | null) => {
    chosenRef.current = id;
    setAssessmentId(id);
    setLedger(id ? await portal.ratesLedger(id).catch(() => null) : null);
    setNotices(id ? await portal.rateNotices(id).catch(() => null) : []);
  };

  /* Opened with the resident's own session, so the notice never sits behind a
     link somebody else could use. */
  const openNotice = async (n: RateNotice) => {
    setOpening(n.id); setNoticeMsg(null);
    try {
      const { blob, fileName } = await portal.rateNoticeDocument(n.id);
      if (Platform.OS === 'web') {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a'); a.href = url; a.target = '_blank'; a.rel = 'noopener'; a.download = fileName;
        document.body.appendChild(a); a.click();
        setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 60000);
      } else setNoticeMsg('Open this notice in the council’s website on this device to save it.');
    } catch (e: any) { setNoticeMsg(e?.message || 'We couldn’t open that notice just now.'); }
    finally { setOpening(null); }
  };
  const chooseEmail = async (byEmail: boolean) => {
    setNoticeMsg(null);
    try { setDelivery(await portal.setNoticeDelivery(byEmail)); setNoticeMsg(byEmail ? 'Your rates notices will come by email from the next one.' : 'Your rates notices will come by post from the next one.'); }
    catch (e: any) { setNoticeMsg(e?.message || 'We couldn’t change that just now.'); }
  };

  if (loading) return <Screen title="Payment history" scroll={false}><Loading label="Loading…" /></Screen>;

  return (
    <Screen title="Payment history">
      <Banner kind="error">{error}</Banner>

      <Text style={styles.head}>YOUR PAYMENTS</Text>
      {/* Same reasoning as the account banner below: an empty list after a
          failed load is not the same thing as "you have never paid us". */}
      {receipts.length === 0 && !error && (
        <EmptyState title="No payments yet" body="Payments you make in the app, at the counter or by BPAY will appear here once they are receipted." />
      )}
      <PaymentsCountLine
        text={
          more && counted
            ? `Showing your ${n(receipts.length)} most recent payments, of ${n(counted.total)} on your account. Your older ones are further back.`
            : more
              ? 'We couldn’t check how many payments are on your account, so there may be older ones that aren’t shown here yet.'
              : allShown
                ? `Showing all ${n(counted ? counted.total : receipts.length)} of your payments.`
                : null
        }
      />

      {receipts.map((r) => (
        <Card key={r.id} style={styles.bottom2}>
          <View style={styles.rowBetween}>
            <View style={styles.fill}>
              <Text style={styles.amount}>{money(r.amount)}</Text>
              <Text style={styles.dim}>{when(r.receiptDate)} · Receipt {r.receiptNumber}</Text>
            </View>
            {r.status === 'reversed'
              ? <Text style={[styles.pill, styles.reversed]}>reversed</Text>
              : <Text style={[styles.pill, styles.issued]}>receipted</Text>}
          </View>
          <Text style={styles.dim}>
            {r.address || r.assessmentNumber}
            {r.cardLast4 ? ` · ${r.cardType || 'Card'} ····${r.cardLast4}` : r.tenderType ? ` · ${r.tenderType.replace(/_/g, ' ')}` : ''}
          </Text>
          {!!r.surcharge && Number(r.surcharge) > 0 && (
            <Text style={styles.dim}>Card surcharge {money(r.surcharge)} (charged to your card, not to your rates)</Text>
          )}
          {r.balanceAfter != null && <Text style={styles.dim}>Balance after this payment: {money(r.balanceAfter)}</Text>}
        </Card>
      ))}
      {/* The whole point of the change: a ratepayer whose history is longer than a
          page has something to press. It is the shared Button, which is a
          Pressable with minHeight 48 and real padding, never hitSlop, which
          React Native Web's Pressable ignores outright, so a control that leans
          on it is 20 pixels high to the finger that has to hit it. */}
      {more && (
        <Button
          title={loadingMore ? 'Loading…' : 'Show earlier payments'}
          variant="ghost"
          busy={loadingMore}
          onPress={showEarlier}
          style={styles.buttonTopBottom}
        />
      )}

      {/* Said plainly rather than left as an empty screen: somebody with no rates
          account linked has no payment history because the council cannot see one
          of their accounts, not because they have never paid.
          `!error` because `accounts` is ALSO empty when the load failed, and
          this used to tell a ratepayer the council could not see their account
          when in truth the app could not reach the server — frightening, and
          untrue. With an error, the banner at the top says what really happened. */}
      {accounts.length === 0 && !error && (
        <Banner kind="info">
          We can’t see a rates account linked to you yet, so there’s no account activity to show. Add your
          property under My Properties, or contact the council and they’ll link it for you.
        </Banner>
      )}
      {/* The sentence above says to contact the council. This is how — one tap,
          on the screen where it was said. */}
      {accounts.length === 0 && !error && <ContactCouncilButton />}

      {accounts.length > 0 && (
        <>
          <Text style={styles.head}>ACCOUNT ACTIVITY</Text>
          {accounts.length > 1 && (
            <View style={styles.bottom3}>
              <FieldLabel>Which account</FieldLabel>
              <Select
                value={assessmentId}
                options={accounts.map((a) => ({ value: a.id, label: a.property ? `${a.property} · ${a.assessmentNumber}` : a.assessmentNumber }))}
                onChange={(v) => pick(v)}
              />
            </View>
          )}
          {!!ledger && (
            <Card>
              <View style={styles.rowBetweenCentred}>
                <Text style={styles.acct}>{ledger.property || ledger.assessmentNumber}</Text>
                <Text style={styles.acctBal}>{money(ledger.balance)}</Text>
              </View>
              <Text style={styles.dim}>Account {ledger.assessmentNumber}</Text>
              <View style={styles.rule} />
              {(ledger.entries || []).length === 0 && <Text style={styles.dim}>Nothing has been posted to this account yet.</Text>}
              {(ledger.entries || []).map((e) => (
                <View key={e.id} style={styles.entry}>
                  <View style={styles.fillPadRight}>
                    <Text style={styles.entryLabel}>{LEDGER_LABEL[e.type] || e.type}</Text>
                    <Text style={styles.dim}>{when(e.date)}{e.reason ? ` · ${e.reason}` : ''}</Text>
                  </View>
                  {/* A negative ledger amount reduces what is owed. Showing the
                      raw sign to a ratepayer reads as a debt, so it is flipped
                      into the words they would use: paid off, or added. */}
                  <Text style={[styles.entryAmount, Number(e.amount) < 0 && styles.entryCredit]}>
                    {Number(e.amount) < 0 ? `− ${money(Math.abs(Number(e.amount)))}` : `+ ${money(Number(e.amount))}`}
                  </Text>
                </View>
              ))}
            </Card>
          )}

          <Text style={styles.head} accessibilityRole="header" aria-level={2}>YOUR NOTICES</Text>
          <View accessibilityLiveRegion="polite" role="status" aria-live="polite">
            {!!noticeMsg && <Text style={styles.countLineText}>{noticeMsg}</Text>}
          </View>
          {notices === null && <Text style={styles.dim}>We couldn’t load the notices on this account just now.</Text>}
          {notices !== null && notices.length === 0 && <Text style={styles.dim}>No notices have been issued on this account yet.</Text>}
          {(notices || []).map((n) => (
            <Card key={n.id} style={styles.bottom2}>
              <Text style={styles.entryLabel}>{NOTICE_LABEL[n.type] || 'Rates notice'}{n.instalmentSeq ? ` ${n.instalmentSeq}` : ''}{n.yearCode ? ` · ${n.yearCode}` : ''}</Text>
              <Text style={styles.dim}>{when(n.issuedDate)} · Notice {n.noticeNumber} · {money(n.amount)}{n.delivery ? ` · sent by ${n.delivery === 'email' ? 'email' : 'post'}` : ''}</Text>
              {n.hasDocument
                ? <Button title={opening === n.id ? 'Opening…' : 'Open notice'} variant="ghost" busy={opening === n.id} onPress={() => openNotice(n)} style={styles.top2} />
                : <Text style={styles.dim}>The printed copy isn’t available in the app yet.</Text>}
            </Card>
          ))}
          {!!delivery && (
            <View style={styles.top2}>
              <CheckRow label="Send my rates notices by email instead of post" value={delivery.byEmail} onChange={(v) => chooseEmail(v)} />
              {!delivery.hasEmail && <Text style={styles.dim}>Add an email address under Account to receive your notices by email.</Text>}
            </View>
          )}
        </>
      )}
    </Screen>
  );
}

/**
 * How many of the ratepayer's payments are on the page, in a sentence a ratepayer
 * would say.
 *
 * ---- IT IS NOT A BANNER, AND NOT AN ERROR ----------------------------------
 *
 * Nothing has gone wrong. The payments loaded, and this is a fact about the
 * screen they have just opened, so it is not the error Banner and it is not the
 * red that the failed-load sentence at the top of this screen uses. Dressing a
 * page count as a failure teaches a resident to look past the red boxes that do
 * matter to them, which on this app include a declined card.
 *
 * ---- IT IS NOT THE STAFF WORDING EITHER -----------------------------------
 *
 * The staff registers say "This register is showing 500 of 41,203 permits. The
 * filters and the search on the columns below look only at these." Every clause
 * of that is about a control an officer has and a ratepayer does not, and the
 * advice it ends with is to narrow a filter. A ratepayer does not need to be told
 * that the endpoint has a ceiling; they need to know their older payments still
 * exist and that the button underneath reaches them. So the number is here and
 * the way out is the button, and neither of them mentions a cap.
 *
 * ---- WHY THE CONTAINER IS RENDERED WHEN THERE IS NOTHING TO SAY -----------
 *
 * The same reason as <Banner> in components/ui.tsx and <WithheldLine> in
 * components/governance.tsx, and the reason this file follows their shape rather
 * than inventing a fourth one. A live region is a promise made in advance:
 * assistive technology speaks what CHANGES inside an element it is already
 * watching, so a role="status" created in the same instant as its first sentence
 * announces nothing at all. This line changes exactly when it matters most - the
 * resident presses Show earlier payments and twenty-five more payments arrive
 * underneath - and a blind ratepayer has to be told that it worked, because
 * nothing else about the screen says so. Mounted empty it draws nothing and takes
 * no height. Polite, not assertive: it is a count, not an interruption.
 */
function PaymentsCountLine({ text }: { text?: string | null }) {
  const styles = useStyles();
  const empty = !text;
  return (
    <View
      style={empty ? styles.countLineEmpty : styles.countLine}
      accessibilityLiveRegion="polite"
      role="status"
      aria-live="polite"
    >
      {empty ? null : <Text style={styles.countLineText}>{text}</Text>}
    </View>
  );
}

const useStyles = makeStyles(() => ({
  head: { ...(type.label as any), color: colors.brand, letterSpacing: 0.6, marginTop: spacing(4), marginBottom: spacing(2) },
  countLine: { marginBottom: spacing(2) },
  /* The same live region with nothing in it: present in the document for
     assistive technology to have been watching, and drawing nothing. */
  countLineEmpty: { height: 0, margin: 0, padding: 0 },
  /* Not colour alone: this is a full sentence and it is legible text, so it
     carries its meaning whether or not the reader sees it as dimmer than the
     cards. */
  countLineText: { color: colors.textDim, fontSize: fs(12.5), lineHeight: 18 },
  amount: { ...(type.h3 as any), color: colors.text },
  dim: { color: colors.textDim, fontSize: fs(12.5), marginTop: 3, lineHeight: 18 },
  pill: { fontSize: fs(11), fontWeight: '700', textTransform: 'uppercase', paddingHorizontal: 8, paddingVertical: 2, borderRadius: radius.pill, overflow: 'hidden' },
  issued: { backgroundColor: colors.successBg, color: colors.success },
  reversed: { backgroundColor: colors.dangerBg, color: colors.danger },
  acct: { ...(type.h3 as any), color: colors.text, flex: 1 },
  acctBal: { ...(type.h3 as any), color: colors.text },
  rule: { height: 1, backgroundColor: colors.line, marginVertical: spacing(3) },
  entry: { flexDirection: 'row', alignItems: 'flex-start', paddingVertical: 7, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
  entryLabel: { color: colors.text, fontSize: fs(14), fontWeight: '600' },
  entryAmount: { color: colors.text, fontSize: fs(14), fontWeight: '700' },
  entryCredit: { color: colors.success },
  /* moved from inline styles (Styling R3) */
  bottom2: { marginBottom: spacing(2) },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' },
  fill: { flex: 1 },
  buttonTopBottom: { marginTop: spacing(1), marginBottom: spacing(2) },
  bottom3: { marginBottom: spacing(3) },
  rowBetweenCentred: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: spacing(2) },
  fillPadRight: { flex: 1, paddingRight: spacing(3) },
  top2: { marginTop: spacing(2) },
}));
