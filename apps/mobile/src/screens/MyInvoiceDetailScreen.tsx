import React, { useCallback, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, spacing, type, makeStyles, fs } from '../theme';
import { Screen } from '../components/Screen';
import { Banner, Button, Card, Field, Loading, SectionTitle, StatusPill } from '../components/ui';
import { portal } from '../api/portal';
import { money, shortDate } from '../util/format';
import type { ResidentInvoiceDetail } from '../api/types';
import type { AppScreenProps } from '../navigation/types';

/**
 * One invoice, line by line, and the one thing the debtor can do about it that
 * is not paying.
 *
 * ---- THE QUERY BOX IS THE POINT OF THIS SCREEN ---------------------------
 * "I think this invoice is wrong" is the third of the four questions a council's
 * accounts receivable team takes all day, and it is the one that changes what
 * the council does: while a query is open the council stops chasing THAT
 * invoice, and the debtor's other invoices carry on. A council that only took
 * queries at the counter is a council whose recovery run sends a final notice
 * to somebody who wrote in three weeks ago.
 *
 * The screen says that in those words, before they ask and after. What it does
 * not say is anything about the recovery step the invoice is at: that is a
 * demand, and a demand is a document the council sends in its own words.
 *
 * ---- WHAT ANSWERING A QUERY DOES AND DOES NOT DO -------------------------
 * It does not move money. If the council agrees the invoice was wrong, the money
 * comes back through a credit note on the ledger, and this screen then shows a
 * smaller balance because the ledger says so. The answer is shown in the
 * council's own words.
 */

export function MyInvoiceDetailScreen({ route }: AppScreenProps<'MyInvoiceDetail'>) {
  const styles = useStyles();
  const { id } = route.params;
  const [d, setD] = useState<ResidentInvoiceDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [asking, setAsking] = useState(false);
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try { setError(null); setD(await portal.myInvoice(id)); }
    catch (e: any) { setError(e?.message || 'Could not load this invoice.'); }
  }, [id]);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  async function ask() {
    if (question.trim().length < 10) {
      setError('Please say what is wrong with the invoice, in a sentence or two. The council has to be able to answer it.');
      return;
    }
    setBusy(true); setError(null);
    try {
      const r = await portal.queryMyInvoice(id, { question: question.trim() });
      setDone(r.note);
      setQuestion(''); setAsking(false);
      await load();
    } catch (e: any) { setError(e?.message || 'Your question could not be sent.'); }
    finally { setBusy(false); }
  }

  if (!d) {
    return (
      <Screen title="Invoice" scroll={false}>
        <Banner kind="error">{error}</Banner>
        {!error && <Loading label="Loading…" />}
      </Screen>
    );
  }

  const owing = Number(d.balance) > 0.005;

  return (
    <Screen title={d.invoiceNumber} refreshing={refreshing}
      onRefresh={async () => { setRefreshing(true); setDone(null); await load(); setRefreshing(false); }}>
      <Banner kind="error">{error}</Banner>
      <Banner kind="success">{done}</Banner>

      <Card>
        <View style={styles.head}>
          <Text style={styles.name}>{owing ? money(d.balance) : money(d.total)}</Text>
          <StatusPill
            label={!owing ? 'paid' : d.underQuery ? 'with the council' : `due ${shortDate(d.dueDate)}`}
            color={!owing ? colors.success : d.underQuery ? colors.textDim : colors.text} />
        </View>
        <Text style={styles.meta}>
          {d.invoiceNumber} · {d.accountName} ({d.debtorNumber})
        </Text>
        <View style={styles.rule} />
        <Row label="Invoice date" value={shortDate(d.invoiceDate)} />
        <Row label="Due" value={shortDate(d.dueDate)} />
        <Row label="Invoice total" value={money(d.total)} />
        {Number(d.gst) > 0 && <Row label="Including GST" value={money(d.gst)} />}
        <Row label="Still owing" value={owing ? money(d.balance) : 'nothing'} bad={owing} />
        {d.description ? <Row label="What it is for" value={d.description} /> : null}
      </Card>

      {d.queryNote ? (
        <View style={d.underQuery ? styles.calloutQuiet : styles.calloutInfo}>
          <Text style={styles.calloutBody}>{d.queryNote}</Text>
        </View>
      ) : null}

      {d.lines.length > 0 && (
        <>
          <SectionTitle>What you were charged for</SectionTitle>
          {d.lines.map((l, n) => (
            <Card key={n}>
              <Text style={styles.lineName}>{l.description || 'Charge'}</Text>
              <Row label="Amount" value={money(l.amount)} />
              {Number(l.quantity) !== 1 && (
                <Row label="How it adds up" value={`${l.quantity} × ${money(l.unitPrice)}`} />
              )}
              {Number(l.gstAmount) > 0 && <Row label="GST" value={money(l.gstAmount)} />}
            </Card>
          ))}
        </>
      )}

      {d.queries.length > 0 && (
        <>
          <SectionTitle>Your questions about this invoice</SectionTitle>
          {d.queries.map((q, n) => (
            <Card key={n}>
              <View style={styles.head}>
                <Text style={styles.lineName}>{shortDate(q.raisedAt)}</Text>
                <StatusPill
                  label={q.status === 'open' ? 'with the council' : q.status === 'answered' ? 'answered' : 'withdrawn'}
                  color={q.status === 'open' ? colors.textDim : q.status === 'answered' ? colors.success : colors.textDim} />
              </View>
              <Text style={styles.body}><Text style={styles.strong}>You asked: </Text>{q.question}</Text>
              {q.answer ? (
                <Text style={styles.body}><Text style={styles.strong}>The council answered: </Text>{q.answer}</Text>
              ) : null}
              {q.status === 'answered' && q.outcome === 'credit_raised' ? (
                <Text style={styles.meta}>
                  A credit note is being raised, so the amount owing above will come down once it is posted.
                </Text>
              ) : null}
            </Card>
          ))}
        </>
      )}

      {/* ---- ASKING ABOUT IT ---------------------------------------------- */}
      {d.canQuery && !asking && (
        <Pressable accessibilityRole="button" onPress={() => setAsking(true)} style={styles.linkBtn}>
          <Text style={styles.linkBtnText}>This invoice looks wrong</Text>
        </Pressable>
      )}
      {d.canQuery && asking && (
        <>
          <SectionTitle>Tell the council what is wrong</SectionTitle>
          <Card>
            <View style={styles.calloutInfo}>
              <Text style={styles.calloutBody}>
                While the council is answering you it will not chase this invoice. Your other invoices are
                unaffected, so please keep paying those as they fall due.
              </Text>
            </View>
            <Field label="What is wrong with it" multiline value={question}
              onChangeText={setQuestion}
              placeholder="Be specific: which charge, and why you think it is wrong. The council answers what you ask." />
            <Button title={busy ? 'Sending…' : 'Send it to the council'} onPress={ask} disabled={busy} />
            <Pressable accessibilityRole="button" onPress={() => { setAsking(false); setQuestion(''); }}
              style={styles.linkBtn}>
              <Text style={styles.linkBtnText}>Never mind</Text>
            </Pressable>
          </Card>
        </>
      )}
      {!d.canQuery && !d.underQuery && owing && (
        <View style={styles.calloutQuiet}>
          <Text style={styles.calloutBody}>
            If this invoice looks wrong, contact the council and it will record your question. The council will stop
            chasing the invoice while it answers you.
          </Text>
        </View>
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
  lineName: { color: colors.text, fontSize: fs(14), fontWeight: '700' },
  meta: { color: colors.textDim, fontSize: fs(12.5), lineHeight: 18, marginTop: 2 },
  body: { color: colors.text, fontSize: fs(13.5), lineHeight: 20, marginTop: spacing(1) },
  strong: { fontWeight: '700' },
  rule: { height: 1, backgroundColor: colors.line, marginVertical: spacing(2), borderRadius: radius.sm },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', paddingVertical: 3 },
  rowLabel: { color: colors.textDim, fontSize: fs(13), flex: 1, paddingRight: spacing(3) },
  rowValue: { color: colors.text, fontSize: fs(13.5), textAlign: 'right', flexShrink: 1 },
  calloutQuiet: { backgroundColor: colors.bg, borderRadius: radius.md, padding: spacing(3), marginBottom: spacing(2) },
  calloutInfo: { backgroundColor: colors.brandWash, borderRadius: radius.md, padding: spacing(3), marginBottom: spacing(2) },
  calloutBody: { color: colors.text, fontSize: fs(13.5), lineHeight: 20 },
  linkBtn: { marginTop: spacing(2), paddingVertical: spacing(2), alignItems: 'center' },
  linkBtnText: { color: colors.brand, fontWeight: '600', fontSize: fs(13.5) },
  /* moved from inline styles (Styling R3) */
  dangerBold: { color: colors.danger, fontWeight: '700' },
}));
