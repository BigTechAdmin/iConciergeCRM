import React, { useCallback, useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { colors, spacing, type, makeStyles, fs } from '../theme';
import { Banner, Button, Field } from '../components/ui';
import { portal } from '../api/portal';
import { money } from '../util/format';

/* =============================================================================
 * ASKING FOR A REVIEW OF A DECISION (build 21a).
 *
 * Shown on an approval in the app. A refused application, or an approval whose
 * conditions the resident disagrees with, can be reviewed within the council's
 * review period. What can be reviewed, and by when, is the server's answer, so
 * this panel never offers a review the server would refuse. A review already
 * asked for shows where it stands and the reasons for the decision.
 * ===========================================================================*/
const OUT: Record<string, string> = { lodged: 'Being reviewed', upheld: 'Decision upheld', varied: 'Conditions varied', overturned: 'Refusal overturned', withdrawn: 'Withdrawn' };
const d = (v?: string | null) => (v ? new Date(`${String(v).slice(0, 10)}T00:00:00`).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' }) : '');

export function PermitReviewPanel({ permitId, onChanged }: { permitId: string; onChanged?: () => void }) {
  const styles = useStyles();
  const [info, setInfo] = useState<any | null>(null);
  const [open, setOpen] = useState(false);
  const [grounds, setGrounds] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const load = useCallback(async () => { try { setInfo(await portal.permitReview(permitId)); } catch { setInfo(null); } }, [permitId]);
  useEffect(() => { load(); }, [load]);
  const send = async () => {
    setBusy(true); setError(null);
    try {
      const r = await portal.askForReview(permitId, grounds);
      setDone(`Your request ${r.reviewNumber} has been sent. A different officer will look at the decision${r.invoiceNumber ? `, and the review fee is in My invoices` : ''}.`);
      setOpen(false); setGrounds(''); await load(); onChanged?.();
    } catch (e: any) { setError(e?.message || 'The review could not be requested.'); } finally { setBusy(false); }
  };
  const withdraw = async () => {
    setError(null);
    try { await portal.withdrawReview(info.review.id); setDone('Your review request has been withdrawn.'); await load(); } catch (e: any) { setError(e?.message || 'It could not be withdrawn.'); }
  };
  if (!info || (!info.review && !info.canReview && !info.reason)) return null;
  const r = info.review;
  return (
    <View style={styles.card}>
      <Banner kind="success">{done}</Banner>
      <Banner kind="error">{error}</Banner>
      {r && (<>
        <Text style={styles.head}>Review {r.reviewNumber}: {OUT[r.status] || r.status}</Text>
        {!!r.decisionNote && <Text style={styles.body}>{r.decisionNote}</Text>}
        {!!r.decidedOn && <Text style={styles.muted}>Decided {d(r.decidedOn)}</Text>}
        {r.status === 'lodged' && <Button title="Withdraw my review request" variant="ghost" onPress={withdraw} />}
      </>)}
      {info.canReview && !open && (<>
        <Text style={styles.head}>{info.about === 'refusal' ? 'Disagree with the refusal?' : 'Disagree with a condition?'}</Text>
        <Text style={styles.body}>You can ask for a different officer to look at the decision again{info.daysLeft != null ? ` within the next ${info.daysLeft} day${info.daysLeft === 1 ? '' : 's'}` : ''}.{info.fee ? ` There is a review fee of ${money(info.fee)}.` : ''}</Text>
        <Button title="Ask for a review" variant="ghost" onPress={() => { setDone(null); setOpen(true); }} />
      </>)}
      {info.canReview && open && (<>
        <Field label="Why should the decision be looked at again?" required multiline value={grounds} onChangeText={setGrounds} placeholder="Explain what you think was missed or got wrong" />
        <View style={styles.row}><Button title="Cancel" variant="ghost" onPress={() => setOpen(false)} style={styles.fill} /><Button title="Send" busy={busy} disabled={grounds.trim().length < 20} onPress={send} style={styles.fill} /></View>
      </>)}
      {!r && !info.canReview && !!info.reason && <Text style={styles.muted}>{info.reason}</Text>}
    </View>
  );
}

const useStyles = makeStyles(() => ({
  card: { marginTop: spacing(3), padding: spacing(3), borderRadius: 12, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.line },
  head: { ...type.body, fontWeight: '700', color: colors.text },
  body: { ...type.body, color: colors.text, marginTop: 4 },
  muted: { ...type.small, color: colors.textDim, marginTop: 4, fontSize: fs(13) },
  row: { flexDirection: 'row', gap: 10, marginTop: spacing(2) },
  fill: { flex: 1 },
}));
