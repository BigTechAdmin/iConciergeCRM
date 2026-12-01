import React, { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { colors, spacing, type, makeStyles, fs } from '../theme';
import { Banner, Button, Card, EmptyState, Field, Lede, Loading, SectionTitle } from '../components/ui';
import { CheckRow, Select } from '../components/inputs';
import { Screen } from '../components/Screen';
import { Ionicons } from '../components/icons';
import { portal } from '../api/portal';
import type { AppScreenProps } from '../navigation/types';

/* =============================================================================
 * INFORMATION ACCESS (build 21b), reached from My Account.
 *
 * Asking the council for information it holds: informally, or by a formal
 * access application with a fee and a due date counted in working days, and
 * asking for an internal review of a formal decision. The resident sees only
 * their own applications, the due date, the decision and its reasons.
 * ===========================================================================*/
const day = (v?: string | null) => (v ? new Date(`${String(v).slice(0, 10)}T00:00:00`).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const money = (n: any) => `$${Number(n || 0).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const KIND: Record<string, string> = { informal: 'Informal request', formal: 'Formal application', internal_review: 'Internal review' };
const STATUS: Record<string, string> = { lodged: 'With the council', consulting: 'Others being consulted', decided: 'Decided', withdrawn: 'Withdrawn', invalid: 'More is needed' };
const DECISION: Record<string, string> = { released_full: 'Released in full', released_part: 'Released in part', refused: 'Refused', not_held: 'Not held by the council', already_available: 'Already available', refused_to_deal: 'Not dealt with', upheld: 'Decision upheld', varied: 'Decision varied', overturned: 'Decision overturned' };

export function InfoAccessScreen(_props: AppScreenProps<'InfoAccess'>) {
  const styles = useStyles();
  const [data, setData] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [reviewing, setReviewing] = useState<any | null>(null);
  const [f, setF] = useState<Record<string, any>>({ kind: 'informal' });
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => { try { setError(null); setData(await portal.myInformationAccess()); } catch (e: any) { setData({ applications: [] }); setError(e?.message || 'Could not load your applications.'); } }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const set = (k: string, v: any) => setF((p) => ({ ...p, [k]: v }));
  const lodge = async () => {
    setBusy(true); setError(null);
    try {
      const r = await portal.lodgeInformationAccess({ kind: f.kind, informationSought: f.informationSought, aboutSelf: !!f.aboutSelf });
      setDone(`${r.applicationNumber} is with the council.${r.dueBy ? ` A decision is due by ${day(r.dueBy)}.` : ''}${r.invoiceNumber ? ` Pay invoice ${r.invoiceNumber} in My invoices.` : ''}`);
      setAsking(false); setF({ kind: 'informal' }); load();
    } catch (e: any) { setError(e?.message || 'The application could not be sent.'); } finally { setBusy(false); }
  };
  const review = async () => {
    setBusy(true); setError(null);
    try {
      const r = await portal.reviewInformationAccess(reviewing.id, f.grounds || '');
      setDone(`Internal review ${r.applicationNumber} is with the council. A decision is due by ${day(r.dueBy)}.${r.invoiceNumber ? ` Pay invoice ${r.invoiceNumber} in My invoices.` : ''}`);
      setReviewing(null); setF({ kind: 'informal' }); load();
    } catch (e: any) { setError(e?.message || 'The review could not be asked for.'); } finally { setBusy(false); }
  };
  const withdraw = async (g: any) => { setError(null); try { await portal.withdrawInformationAccess(g.id); setDone(`${g.applicationNumber} withdrawn.`); load(); } catch (e: any) { setError(e?.message || 'It could not be withdrawn.'); } };

  if (reviewing) {
    return (
      <Screen title="Ask for a review" onBack={() => setReviewing(null)} footerNote={<Banner kind="error">{error}</Banner>}
        footer={<View style={styles.row}><Button title="Cancel" variant="ghost" onPress={() => setReviewing(null)} style={styles.fill} /><Button title="Send" busy={busy} onPress={review} style={styles.fill} /></View>}>
        <Lede>An officer who did not make the decision on {reviewing.applicationNumber} looks at it again.{reviewing.reviewDaysLeft != null ? ` You have ${reviewing.reviewDaysLeft} working days left to ask.` : ''}</Lede>
        <Field label="Why the decision should be reviewed" multiline value={f.grounds || ''} onChangeText={(v) => set('grounds', v)} />
      </Screen>
    );
  }
  if (asking) {
    const kinds = [{ value: 'informal', label: 'Informal request (no fee)' }, ...(data?.formalOpen ? [{ value: 'formal', label: `Formal application (${money(data.formalFee)})` }] : [])];
    return (
      <Screen title="Ask for information" onBack={() => setAsking(false)} footerNote={<Banner kind="error">{error}</Banner>}
        footer={<View style={styles.row}><Button title="Cancel" variant="ghost" onPress={() => setAsking(false)} style={styles.fill} /><Button title="Send" busy={busy} onPress={lodge} style={styles.fill} /></View>}>
        <Lede>{f.kind === 'formal' ? `The council decides a formal application within ${data?.formalDays} working days, counted from today.` : 'Many requests are answered informally. You can make a formal application if the council asks you to, or if you would rather.'}</Lede>
        <Select label="Kind of request" value={f.kind} options={kinds} onChange={(v) => set('kind', v || 'informal')} />
        <Field label="The information you are asking for" multiline value={f.informationSought || ''} onChangeText={(v) => set('informationSought', v)} placeholder="Be as specific as you can: the subject, the property, the dates" />
        <CheckRow label="It is about me" value={!!f.aboutSelf} onChange={(v) => set('aboutSelf', v)} />
      </Screen>
    );
  }
  const apps = data?.applications || [];
  return (
    <Screen title="Information access" refreshing={false} onRefresh={load}>
      <Banner kind="success">{done}</Banner>
      <Banner kind="error">{error}</Banner>
      {data === null ? <Loading label="Loading…" /> : (<>
        <Lede>Ask the council for information it holds. You see only your own applications.</Lede>
        <Button title="Ask for information" onPress={() => { setDone(null); setAsking(true); }} />
        <SectionTitle>My applications</SectionTitle>
        {!apps.length && <EmptyState icon={<Ionicons name="folder-open-outline" size={40} color={colors.brandLight} />} title="No applications yet" body="Requests for information you make show here, with the due date and the decision." />}
        {apps.map((g: any) => (
          <Card key={g.id} style={styles.block}>
            <View style={styles.rowBetween}><Text style={styles.name}>{KIND[g.kind] || g.kind}</Text><Text style={styles.status}>{STATUS[g.status] || g.status}</Text></View>
            <Text style={styles.body} numberOfLines={3}>{g.informationSought}</Text>
            <Text style={styles.muted}>{g.applicationNumber}, lodged {day(g.lodgedOn)}{g.dueBy && ['lodged', 'consulting'].includes(g.status) ? `, due ${day(g.dueBy)}` : ''}{g.invoiceNumber ? `, invoice ${g.invoiceNumber}` : ''}</Text>
            {g.decision && <Text style={styles.body}>{DECISION[g.decision] || g.decision}</Text>}
            {g.decisionNote && <Text style={styles.body}>{g.decisionNote}</Text>}
            {g.canReview && <Button title="Ask for an internal review" variant="ghost" onPress={() => { setDone(null); setReviewing(g); }} />}
            {g.canWithdraw && <Button title="Withdraw" variant="ghost" onPress={() => withdraw(g)} />}
          </Card>
        ))}
      </>)}
    </Screen>
  );
}

const useStyles = makeStyles(() => ({
  block: { marginTop: spacing(3) },
  row: { flexDirection: 'row', gap: 10 },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  fill: { flex: 1 },
  name: { ...type.body, fontWeight: '700', color: colors.text, flexShrink: 1 },
  muted: { ...type.small, color: colors.textDim, marginTop: 4 },
  body: { ...type.body, color: colors.text, marginTop: 4 },
  status: { color: colors.brand, fontWeight: '700', fontSize: fs(12.5) },
}));
