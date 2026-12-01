import React, { useCallback, useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, spacing, makeStyles, status, fs } from '../theme';
import { Banner, Button, Loading } from '../components/ui';
import { FieldLabel } from '../components/inputs';
import { Screen } from '../components/Screen';
import { portal } from '../api/portal';
import { PermitReviewPanel } from './PermitReviewPanel';
import { FinalInspectionPanel } from './FinalInspectionPanel';
import { prettyStatus, money } from '../util/format';
import type { AppScreenProps } from '../navigation/types';

const d = (v?: string | null) => v ? new Date(v).toLocaleDateString('en-AU', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';


// A function, not a table: it reads the live theme each time, so a council
// theme that arrives while the app is open recolours these pills too.
const STATUS = (): Record<string, { label: string; bg: string; fg: string }> => ({
  draft: { label: 'Draft', bg: status.final.bg, fg: status.final.fg },
  lodged: { label: 'Lodged', bg: status.draft.bg, fg: status.pending.fg },
  under_review: { label: 'Under review', bg: status.new.bg, fg: status.new.fg },
  approved: { label: 'Approved', bg: status.active.bg, fg: status.ok.fg },
  issued: { label: 'Issued', bg: status.issued.bg, fg: status.issued.fg },
  active: { label: 'Active', bg: status.issued.bg, fg: status.issued.fg },
  expired: { label: 'Expired', bg: colors.dangerBg, fg: status.refused.fg },
  refused: { label: 'Refused', bg: colors.dangerBg, fg: status.refused.fg },
  cancelled: { label: 'Cancelled', bg: status.final.bg, fg: status.final.fg },
});
/** Same rules as the list card: expiry beats the stored status, and a status
 *  this app has no label for is at least tidied into English rather than shown
 *  as the database spells it. */
const pillFor = (s: string, isExpired?: boolean) =>
  isExpired ? STATUS().expired : (STATUS()[s] || { label: prettyStatus(s), bg: status.final.bg, fg: status.final.fg });

export function PermitDetailScreen({ navigation, route }: AppScreenProps<'PermitDetail'>) {
  const styles = useStyles();
  const { id, reference } = route.params;
  const [p, setP] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try { setError(null); setP(await portal.permit(id)); }
    catch (e: any) { setError(e?.message || 'Could not load this permit.'); }
  }, [id]);
  // useFocusEffect, not useEffect: this screen sits in the back stack while the
  // council works on the application, and with a plain effect a permit approved
  // and issued in the meantime still read "Lodged" when the resident tapped
  // back onto it. Every other detail screen in the app refreshes on focus.
  useFocusEffect(useCallback(() => { load(); }, [load]));

  /* Withdrawing it. The window belongs to the server (`canWithdraw` and
     `withdrawClosedReason`), from the same method the write enforces, so this
     screen cannot offer a control the server would refuse. */
  const withdraw = async () => {
    setBusy(true); setError(null);
    try {
      await portal.withdrawPermit(id, { reason: reason.trim() || undefined });
      setConfirming(false); setReason('');
      setNotice(Number(p?.paidToRefund) > 0
        ? `Your application has been withdrawn. You have paid ${money(p.paidToRefund)} on it, and the council will be in touch about refunding that.`
        : 'Your application has been withdrawn.');
      await load();
    } catch (e: any) { setError(e?.message || 'Your application could not be withdrawn.'); }
    finally { setBusy(false); }
  };

  const Row = ({ label, value }: { label: string; value?: string | null }) => value ? (
    <View style={styles.row}><Text style={styles.rLabel}>{label}</Text><Text style={styles.rVal}>{value}</Text></View>
  ) : null;

  return (
    <Screen title={`Permit · ${reference || ''}`.trim()} scroll>
      <Banner kind="error">{error}</Banner>
      <Banner kind="success">{notice}</Banner>
      {!p && !error ? <Loading label="Loading permit…" /> : p ? (
        <>
          <View style={styles.head}>
            <Text style={styles.type}>{p.typeName}</Text>
            {(() => { const pill = pillFor(p.status, p.isExpired); return <View style={[styles.pill, { backgroundColor: pill.bg }]}><Text style={[styles.pillText, { color: pill.fg }]}>{pill.label}</Text></View>; })()}
          </View>
          <Text style={styles.num}>{p.permitNumber}</Text>

          {/* ---- CORRECTING IT -------------------------------------------
              A resident could lodge a permit and then only ring the council if
              they had typed the wrong address. They can correct it themselves
              now, while the council is still looking at it and the fee has not
              been paid.

              `canEdit` and `editClosedReason` are the SERVER'S answer, from the
              same method the save enforces, so this screen never offers an Edit
              button the save would refuse, and never hides one it would allow.
              When the window has closed the reason is shown rather than the
              button simply being absent: somebody looking for an Edit button
              that is not there rings up to ask why. */}
          {p.canEdit === true ? (
            <Button
              title="Edit this application"
              variant="ghost"
              onPress={() => navigation.navigate('ApplyPermit', { editId: id })}
              style={styles.top3}
            />
          ) : p.editClosedReason ? (
            <Text style={styles.editClosed}>{p.editClosedReason}</Text>
          ) : null}

          {/* ---- TAKING IT BACK -------------------------------------------
              A resident could lodge a permit and never undo it. They can
              withdraw the application themselves now, right up to the moment
              the council issues the permit, and deliberately even after they
              have paid: somebody who has paid and then finds they do not need
              it is exactly who this is for.

              The amount already paid is named BEFORE they confirm, not after.
              A refund is the council's to make, and a product that lets
              somebody withdraw a permit they have paid $150 for without
              mentioning the $150 has told them something by leaving it out. */}
          {p.canWithdraw === true && (confirming ? (
            <View style={styles.confirmBox}>
              <Text style={styles.confirmText}>Withdraw this application?</Text>
              {Number(p.paidToRefund) > 0 && (
                <Text style={styles.confirmMoney}>
                  You have paid {money(p.paidToRefund)} on this application. Withdrawing it does not refund that
                  automatically: the council will arrange the refund, and you can contact them about it.
                </Text>
              )}
              <FieldLabel>Why are you withdrawing it? (optional)</FieldLabel>
              <TextInput
                accessibilityLabel="Why are you withdrawing it? (optional)"
                value={reason}
                onChangeText={setReason}
                placeholder="e.g. the works are no longer going ahead"
                placeholderTextColor={colors.textDim}
                multiline
                style={styles.reasonBox}
              />
              <View style={styles.rowGapTop}>
                <Button title="Keep it" variant="ghost" onPress={() => { setConfirming(false); setReason(''); }} style={styles.fill} />
                <Button title="Yes, withdraw it" variant="danger" busy={busy} onPress={withdraw} style={styles.fill} />
              </View>
            </View>
          ) : (
            <Button title="Withdraw this application" variant="danger" onPress={() => setConfirming(true)} style={styles.top2} />
          ))}
          {/* 21a: asking for a review of a refusal or of conditions. */}
          <PermitReviewPanel permitId={id} onChanged={load} />
          {/* 24: the final inspection, and the certificate of compliance. */}
          <FinalInspectionPanel permitId={id} />
          {p.canWithdraw === false && !!p.withdrawClosedReason && p.status !== 'cancelled' && (
            <Text style={styles.editClosed}>{p.withdrawClosedReason}</Text>
          )}

          <View style={styles.card}>
            <Row label="Category" value={p.category} />
            {/* A permit is read back in the words it was ASKED in. The
                application form's questions belong to the permit type now, so a
                companion animal registration that asked "Anything the council
                should know about your animal" does not report the answer back
                under "Description". Where the type asks for no place of its own
                this row still carries the property the permit is attached to,
                which is a location and is labelled as one. */}
            <Row label={p.asksLocation ? (p.locationLabel || 'Location') : 'Location'} value={p.location} />
            <Row label={p.descriptionLabel || 'Description'} value={p.description} />
            <Row label="Lodged" value={p.lodgedDate ? d(p.lodgedDate) : null} />
            <Row label="Decision" value={p.decisionDate ? d(p.decisionDate) : null} />
            <Row label="Issued" value={p.issuedDate ? d(p.issuedDate) : null} />
            {/* `startDate` and `holderReference` have always been returned and
                were never drawn. The start date is half of "when is this permit
                actually valid" — an issued permit that does not begin until
                next month is a different thing from one in force today — and
                the holder reference is the number the resident put on their own
                paperwork, which is how they recognise which permit this is. */}
            <Row label="Valid from" value={p.startDate ? d(p.startDate) : null} />
            <Row label={p.isExpired ? 'Expired' : 'Expires'} value={p.expiryDate ? d(p.expiryDate) : null} />
            <Row label="Your reference" value={p.holderReference} />
            <Row label="Statutory reference" value={p.statutoryReference} />
            {p.refusedReason ? <Row label="Reason" value={p.refusedReason} /> : null}
          </View>

          {(p.typeFields || []).some((f: any) => p.customData && p.customData[f.code]) && (
            <>
              <Text style={styles.section}>{p.detailsHeading || 'Application details'}</Text>
              <View style={styles.card}>
                {(p.typeFields || []).map((f: any) => p.customData?.[f.code] ? <Row key={f.code} label={f.label} value={String(p.customData[f.code])} /> : null)}
              </View>
            </>
          )}

          {(p.conditions || []).length > 0 && (
            <>
              <Text style={styles.section}>Conditions</Text>
              <View style={styles.card}>
                {p.conditions.map((c: any, i: number) => (
                  <View key={i} style={styles.cond}><Text style={styles.condNo}>{c.conditionNumber || i + 1}.</Text><Text style={styles.condText}>{c.text}</Text></View>
                ))}
              </View>
            </>
          )}

          {/* The Fees block used to appear only when there were itemised fee
              ROWS. A permit type whose fee is carried on the permit itself
              (`feeTotal`) with no rows behind it therefore showed no amount at
              all — after the list card the resident had just tapped said
              "Fee $150.00". Now the total is what decides whether there is a
              fee to talk about, and the rows are the detail underneath it when
              they exist. */}
          {(Number(p.feeTotal) > 0 || (p.fees || []).length > 0) && (
            <>
              <Text style={styles.section}>Fees</Text>
              <View style={styles.card}>
                {(p.fees || []).map((f: any, i: number) => (
                  <View key={i} style={styles.row}>
                    <Text style={styles.rLabel}>{f.description}{f.isPaid ? ' · paid' : ''}</Text>
                    <Text style={styles.rVal}>{money(f.amount)}</Text>
                  </View>
                ))}
                {Number(p.feeTotal) > 0 && (
                  <View style={[styles.row, (p.fees || []).length > 0 && styles.totalRow]}>
                    <Text style={styles.totalLabel}>Total fee</Text>
                    <Text style={styles.totalValue}>{money(p.feeTotal)}</Text>
                  </View>
                )}
              </View>
              {/* ---- Paying it ---------------------------------------------
                  This used to read "Permit fees are paid to the council —
                  contact them if you're not sure whether this one has been
                  paid", which was honest and was also the only one of the three
                  money paths in the app that sent the resident back to the
                  telephone. Rates and venue hire both take a card.

                  The decision about whether anything is payable belongs to the
                  server, not to this screen: `fees` carries `isPaid` per fee, so
                  the button appears when there is an unpaid fee and the paid
                  line appears when there is not. A permit with a total and no
                  itemised rows behind it is still offered, because the fee is
                  real either way and the server works out the amount. */}
              {Number(p.feeTotal) > 0 && (() => {
                const rows = (p.fees || []) as any[];
                const unpaid = rows.length > 0 ? rows.filter((f) => !f.isPaid) : [];
                const owing = rows.length > 0
                  ? unpaid.reduce((n: number, f: any) => n + Number(f.amount || 0), 0)
                  : Number(p.feeTotal);
                // A cancelled permit is not a bill. Paying one would be money the
                // council then had to refund, so the offer is withdrawn and the
                // reason is not dressed up as a payment screen.
                const payable = owing > 0.005 && p.status !== 'cancelled';
                if (!payable) {
                  return rows.length > 0 && unpaid.length === 0
                    ? <Text style={styles.feePaid}>This fee has been paid — thank you. Your receipt is on the payment itself.</Text>
                    : <Text style={styles.feeNote}>Permit fees are paid to the council. Contact them if you are not sure whether this one has been paid.</Text>;
                }
                return (
                  <>
                    <Button
                      title={`Pay ${money(owing)} now`}
                      onPress={() => navigation.navigate('PayPermit', { id, reference: p.permitNumber || reference })}
                      style={styles.top3}
                    />
                    <Text style={styles.feeNote}>
                      Paid by card through the council’s payment gateway, the same way rates and venue hire are paid. You
                      can also pay at the council if you would rather.
                    </Text>
                  </>
                );
              })()}
            </>
          )}
        </>
      ) : null}
    </Screen>
  );
}

const useStyles = makeStyles(() => ({
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  type: { fontSize: fs(18), fontWeight: '700', color: colors.brand, flex: 1 },
  num: { color: colors.textDim, fontSize: fs(13), marginTop: 2 },
  pill: { borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 3 },
  pillText: { fontSize: fs(11), fontWeight: '600' },
  card: { backgroundColor: colors.card, borderRadius: radius.md, padding: spacing(4), marginTop: spacing(3), borderWidth: 1, borderColor: colors.line },
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: 12, paddingVertical: 5 },
  rLabel: { color: colors.textDim, fontSize: fs(13), flexShrink: 1 },
  rVal: { color: colors.text, fontSize: fs(13), fontWeight: '600', textAlign: 'right', flexShrink: 1, maxWidth: '60%' },
  section: { fontSize: fs(12), fontWeight: '700', color: colors.textDim, textTransform: 'uppercase', letterSpacing: 0.5, marginTop: spacing(4), marginBottom: spacing(1) },
  cond: { flexDirection: 'row', gap: 8, paddingVertical: 4 },
  condNo: { color: colors.brand, fontWeight: '700', fontSize: fs(13) },
  condText: { color: colors.text, fontSize: fs(13), flex: 1, lineHeight: 19 },
  totalRow: { borderTopWidth: 1, borderTopColor: colors.line, marginTop: spacing(2), paddingTop: spacing(2) },
  totalLabel: { color: colors.text, fontSize: fs(13), fontWeight: '700' },
  totalValue: { color: colors.brand, fontSize: fs(15), fontWeight: '800', textAlign: 'right' },
  feeNote: { color: colors.textDim, fontSize: fs(12), lineHeight: 17, marginTop: spacing(2) },
  feePaid: { color: colors.success, fontSize: fs(12.5), lineHeight: 18, marginTop: spacing(2), fontWeight: '600' },
  editClosed: { color: colors.textDim, fontSize: fs(12.5), lineHeight: 18, marginTop: spacing(3) },
  confirmBox: { backgroundColor: colors.dangerBg, borderRadius: radius.md, padding: spacing(4), marginTop: spacing(3) },
  confirmText: { color: colors.text, fontSize: fs(15), fontWeight: '700', marginBottom: spacing(2) },
  confirmMoney: { color: colors.text, fontSize: fs(13), lineHeight: 19, marginBottom: spacing(3) },
  reasonBox: {
    borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white, borderRadius: radius.sm,
    paddingHorizontal: 12, paddingVertical: 11, minHeight: 60, fontSize: fs(15), color: colors.text, textAlignVertical: 'top',
  },
  /* moved from inline styles (Styling R3) */
  top3: { marginTop: spacing(3) },
  rowGapTop: { flexDirection: 'row', gap: 10, marginTop: spacing(3) },
  fill: { flex: 1 },
  top2: { marginTop: spacing(2) },
}));
