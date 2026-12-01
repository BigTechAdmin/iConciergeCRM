import React, { useCallback, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { Ionicons } from '../components/icons';
import { colors, radius, spacing, type, makeStyles, fs } from '../theme';
import { Screen } from '../components/Screen';
import { Banner, Button, Card, EmptyState, Lede, Loading, SectionTitle, StatusPill } from '../components/ui';
import { portal } from '../api/portal';
import { money, shortDate } from '../util/format';
import type { ResidentInvoiceList } from '../api/types';
import type { AppScreenProps } from '../navigation/types';

/**
 * The invoices the council has raised against this person, and what their
 * account has left to run.
 *
 * ---- WHAT THIS SCREEN IS FOR ----------------------------------------------
 * A council's accounts receivable team takes the same four questions all day:
 * what do I owe, can I have a copy, I think this invoice is wrong, and I cannot
 * pay it all at once. Every one of them is answerable here, and the last two are
 * the ones that change what the council does next.
 *
 * ---- WHY THE ARRANGEMENT IS AT THE TOP ------------------------------------
 * Because the question somebody paying by instalments actually has is "am I up
 * to date", and the answer is a date. A debtor who can see that their next
 * instalment is due on the 14th does not ring up, and a debtor who cannot see it
 * rings up on the 13th.
 *
 * ---- WHAT IS DELIBERATELY NOT HERE ---------------------------------------
 * THE REASON A DEBTOR IS ON HOLD. That the council is not currently chasing them
 * is theirs to know and is shown; the council's reasoning about a person — a
 * deceased estate, an insolvency, a hardship case — is the council's own record
 * of its own decision.
 * THE RECOVERY STEP THEY ARE AT. A screen that told somebody they were "at the
 * final notice" would be a demand nobody approved, and the demand itself is a
 * document the council sends in its own words.
 * ANY OTHER DEBTOR'S ANYTHING: every read is scoped on the server to this
 * customer's own debtor accounts.
 */

const FREQ: Record<string, string> = {
  weekly: 'a week', fortnightly: 'a fortnight', monthly: 'a month', quarterly: 'a quarter',
};

export function MyInvoicesScreen({ navigation }: AppScreenProps<'MyInvoices'>) {
  const styles = useStyles();
  const [d, setD] = useState<ResidentInvoiceList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try { setError(null); setD(await portal.myInvoices()); }
    catch (e: any) { setError(e?.message || 'Could not load your invoices.'); }
  }, []);
  /* On focus rather than once. A payment can be allocated and an arrangement can
     move while the app is open, and a screen that is right only on its first
     load is one that tells somebody an instalment is still owing after they
     have paid it. */
  useFocusEffect(useCallback(() => { load(); }, [load]));

  if (!d) {
    return (
      <Screen title="My invoices" scroll={false}>
        <Banner kind="error">{error}</Banner>
        {!error && <Loading label="Loading…" />}
      </Screen>
    );
  }

  const open = d.invoices.filter((i) => Number(i.balance) > 0.005);
  const settled = d.invoices.filter((i) => !(Number(i.balance) > 0.005));

  return (
    <Screen title="My invoices" refreshing={refreshing}
      onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }}>
      <Banner kind="error">{error}</Banner>
      {/* 21a: bonds and deposits the council holds, and claiming them back. */}
      <Button title="Bonds and deposits" variant="ghost" onPress={() => navigation.navigate('MyBonds')} />

      {d.invoices.length === 0 && !error && (
        <EmptyState icon={<Ionicons name="receipt-outline" size={34} color={colors.textDim} />}
          title="The council has not invoiced you"
          body="Invoices for things like hall hire, ground hire, trade waste, a licence or reinstatement work would appear here. Rates and penalty notices are not invoices and have their own screens." />
      )}

      {d.invoices.length > 0 && (
        <>
          <Lede>{d.help}</Lede>
          {d.councilWording ? (
            <View style={styles.calloutQuiet}><Text style={styles.calloutBody}>{d.councilWording}</Text></View>
          ) : null}

          {/* ---- THE ACCOUNTS, AND WHAT EACH ONE HAS LEFT TO RUN ----------- */}
          {d.accounts.map((a) => (
            <Card key={a.id}>
              <View style={styles.head}>
                <Text style={styles.name}>{a.name}</Text>
                <StatusPill
                  label={Number(a.balance) > 0.005 ? money(a.balance) : 'nothing owing'}
                  color={Number(a.balance) > 0.005 ? colors.text : colors.success} />
              </View>
              <Text style={styles.meta}>Account {a.debtorNumber}</Text>
              <View style={styles.rule} />
              {a.arrangementStatus === 'active' && (
                <>
                  <Row label="Paying by instalments"
                    value={`${money(a.instalmentAmount)} ${FREQ[String(a.frequency)] || ''}`.trim()} />
                  <Row label="Next instalment due" value={shortDate(a.arrangementNextDueOn)} />
                  <Row label="Paid off so far"
                    value={`${money(a.arrangementPaid)} of ${money(a.arrangementTotal)}`} />
                  <View style={styles.calloutGood}>
                    <Text style={styles.calloutBody}>
                      While the instalments arrive on time the council will not send you a recovery notice. If
                      something changes, contact the council before an instalment is missed rather than after.
                    </Text>
                  </View>
                </>
              )}
              {a.arrangementStatus === 'proposed' && (
                <View style={styles.callout}>
                  <Text style={styles.calloutTitle}>Your proposal is with the council</Text>
                  <Text style={styles.calloutBody}>
                    You have asked to pay {money(a.instalmentAmount)} {FREQ[String(a.frequency)] || ''}. It is not
                    agreed yet and somebody at the council has to decide it. While it waits the council will not send
                    you a recovery notice, and the amount owing does not change.
                  </Text>
                </View>
              )}
              {a.onHold && (
                <View style={styles.calloutQuiet}>
                  <Text style={styles.calloutBody}>
                    The council is not currently sending notices on this account. The amount owing has not changed.
                  </Text>
                </View>
              )}
              {a.referred && (
                <View style={styles.callout}>
                  <Text style={styles.calloutTitle}>This account has been referred for recovery</Text>
                  <Text style={styles.calloutBody}>
                    The council has passed it to someone else to act on. Contact the council if you want to discuss
                    paying it.
                  </Text>
                </View>
              )}
              {Number(a.balance) > 0.005 && !a.onHold && (
                <Pressable accessibilityRole="button"
                  onPress={() => navigation.navigate('PayMyAccount', { debtorId: a.id, accountName: a.name })}
                  style={styles.payBtn}>
                  <Text style={styles.payBtnText}>Pay this account</Text>
                </Pressable>
              )}
              {d.canAskForArrangement && Number(a.balance) > 0.005
                && !['proposed', 'active'].includes(String(a.arrangementStatus)) && (
                <Pressable accessibilityRole="button"
                  onPress={() => navigation.navigate('AskForArrangement', { debtorId: a.id, accountName: a.name })}
                  style={styles.linkBtn}>
                  <Text style={styles.linkBtnText}>I cannot pay it all at once</Text>
                </Pressable>
              )}
            </Card>
          ))}

          {open.length > 0 && <SectionTitle>Still to pay</SectionTitle>}
          {open.map((i) => (
            <Pressable key={i.id} accessibilityRole="button"
              accessibilityLabel={`Invoice ${i.invoiceNumber}, ${money(i.balance)} owing, due ${shortDate(i.dueDate)}`}
              onPress={() => navigation.navigate('MyInvoiceDetail', { id: i.id })}>
              <Card>
                <View style={styles.head}>
                  <Text style={styles.name}>{money(i.balance)}</Text>
                  <StatusPill
                    label={i.queryStatus === 'open' ? 'You have asked about this'
                      : i.overdue ? `${i.daysPastDue} days overdue` : `due ${shortDate(i.dueDate)}`}
                    color={i.queryStatus === 'open' ? colors.textDim
                      : i.overdue ? colors.danger : colors.text} />
                </View>
                <Text style={styles.meta}>
                  {i.invoiceNumber}
                  {i.description ? ` · ${i.description}` : ''}
                  {d.accounts.length > 1 ? ` · ${i.accountName}` : ''}
                </Text>
                {i.queryStatus === 'open' && (
                  <View style={styles.calloutQuiet}>
                    <Text style={styles.calloutBody}>
                      The council has your question and will not chase this invoice until it has answered you.
                    </Text>
                  </View>
                )}
                {/* 26 November testing: pay this one invoice on its own. */}
                {i.queryStatus !== 'open' && Number(i.balance) > 0.005 && (i as any).debtorId && (
                  <Pressable accessibilityRole="button" accessibilityLabel={`Pay invoice ${i.invoiceNumber}`}
                    onPress={() => navigation.navigate('PayMyAccount', { debtorId: (i as any).debtorId, accountName: i.accountName, invoiceId: i.id } as any)}
                    style={styles.payBtn}>
                    <Text style={styles.payBtnText}>Pay this invoice</Text>
                  </Pressable>
                )}
              </Card>
            </Pressable>
          ))}

          {settled.length > 0 && <SectionTitle>Paid</SectionTitle>}
          {settled.map((i) => (
            <Pressable key={i.id} accessibilityRole="button"
              onPress={() => navigation.navigate('MyInvoiceDetail', { id: i.id })}>
              <Card>
                <View style={styles.head}>
                  <Text style={styles.nameQuiet}>{money(i.total)}</Text>
                  <StatusPill label="paid" color={colors.success} />
                </View>
                <Text style={styles.meta}>
                  {i.invoiceNumber}{i.description ? ` · ${i.description}` : ''}
                </Text>
              </Card>
            </Pressable>
          ))}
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
  head: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: spacing(2) },
  name: { ...(type.h3 as any), color: colors.text, flexShrink: 1 },
  nameQuiet: { ...(type.h3 as any), color: colors.textDim, flexShrink: 1 },
  meta: { color: colors.textDim, fontSize: fs(12.5), lineHeight: 18, marginTop: 2 },
  rule: { height: 1, backgroundColor: colors.line, marginVertical: spacing(2), borderRadius: radius.sm },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', paddingVertical: 3 },
  rowLabel: { color: colors.textDim, fontSize: fs(13), flex: 1, paddingRight: spacing(3) },
  rowValue: { color: colors.text, fontSize: fs(13.5), textAlign: 'right', flexShrink: 1 },
  callout: { backgroundColor: colors.warnBg, borderRadius: radius.md, padding: spacing(3), marginTop: spacing(2) },
  calloutQuiet: { backgroundColor: colors.bg, borderRadius: radius.md, padding: spacing(3), marginTop: spacing(2) },
  calloutGood: { backgroundColor: colors.successBg, borderRadius: radius.md, padding: spacing(3), marginTop: spacing(2) },
  calloutTitle: { ...(type.label as any), color: colors.text, fontWeight: '700', marginBottom: 4 },
  calloutBody: { color: colors.text, fontSize: fs(13.5), lineHeight: 20 },
  payBtn: {
    marginTop: spacing(3), backgroundColor: colors.brand, borderRadius: radius.md,
    paddingVertical: spacing(3), alignItems: 'center',
  },
  payBtnText: { color: colors.white, fontWeight: '700', fontSize: fs(14.5) },
  linkBtn: { marginTop: spacing(2), paddingVertical: spacing(2), alignItems: 'center' },
  linkBtnText: { color: colors.brand, fontWeight: '600', fontSize: fs(13.5) },
  /* moved from inline styles (Styling R3) */
  dangerBold: { color: colors.danger, fontWeight: '700' },
}));
