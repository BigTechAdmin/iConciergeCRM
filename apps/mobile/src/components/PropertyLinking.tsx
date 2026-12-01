import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from './icons';
import { colors, radius, spacing, makeStyles, fs } from '../theme';
import { Banner, Button, Field } from './ui';
import { portal, type RatesProof } from '../api/portal';

/* =============================================================================
 * LINKING A PROPERTY YOURSELF, and proving the rates account.
 *
 * Shared by sign-up, Add a Property and My Properties so the four answers a
 * resident can give, and the words used for them, are the same everywhere.
 *
 * The rule the server enforces (migration 0325) is the one these screens explain:
 * the property is theirs to use straight away; the rates account opens only for
 * an owner or managing agent who proves the rates notice; a renter never sees
 * the rates for the place they rent, because those are the landlord's.
 * ========================================================================== */

export const RELATIONSHIPS: { value: string; label: string; sub: string }[] = [
  { value: 'owner', label: 'I own it', sub: 'Or I pay the rates' },
  { value: 'tenant', label: 'I rent it', sub: 'Rates are not shown to renters' },
  { value: 'agent', label: 'I manage it for the owner', sub: 'Property manager or agent' },
  { value: 'occupier', label: 'I live here', sub: 'Family member or other occupant' },
];
export const RELATIONSHIP_LABEL: Record<string, string> = {
  owner: 'Owner', ratepayer: 'Owner', agent: 'Managing agent', tenant: 'Renter', occupier: 'Occupier', other: 'Occupier',
};
export const isRatesRelationship = (r?: string | null) => r === 'owner' || r === 'agent' || r === 'ratepayer';

/** Four large choices rather than a dropdown: this is the question that decides
 *  what the resident will see, so it is asked plainly and answered in one tap. */
export function RelationshipChoice({ value, onChange }: { value: string | null; onChange: (v: string) => void }) {
  const styles = useStyles();
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel="How are you connected to this property?" style={styles.gapBottom}>
      {RELATIONSHIPS.map((r) => {
        const on = value === r.value;
        return (
          <Pressable key={r.value} accessibilityRole="radio" accessibilityState={{ checked: on }} aria-checked={on} onPress={() => onChange(r.value)}
            style={({ pressed }) => [styles.choice, on && styles.choiceOn, pressed && styles.pressedFade]}>
            <Ionicons name={on ? 'radio-button-on' : 'radio-button-off'} size={20} color={on ? colors.brand : colors.textDim} />
            <View style={styles.fill}>
              <Text style={styles.choiceLabel}>{r.label}</Text>
              <Text style={styles.choiceSub}>{r.sub}</Text>
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

/** The two boxes an owner fills in from their rates notice. Used inline, so it
 *  never needs a property id; the parent decides what to do with the values. */
export function RatesProofFields({ ratesProof, assessmentNumber, noticeAmount, onChange }: {
  ratesProof: RatesProof;
  assessmentNumber: string;
  noticeAmount: string;
  onChange: (patch: { assessmentNumber?: string; noticeAmount?: string }) => void;
}) {
  if (ratesProof === 'staff') return null;
  return (
    <>
      <Field label="Assessment number (from your rates notice)" value={assessmentNumber} autoCapitalize="characters"
        onChangeText={(v) => onChange({ assessmentNumber: v })} />
      {ratesProof === 'assessment_and_notice' && (
        <Field label="Total amount on your latest rates notice" value={noticeAmount} keyboardType="decimal-pad" placeholder="For example 1234.56"
          onChangeText={(v) => onChange({ noticeAmount: v })} />
      )}
    </>
  );
}

/**
 * The card on a property an owner or agent linked but has not yet proved the
 * rates notice for. Everything else about the property already works; this is
 * the one thing still to do, and it says so.
 */
export function ConfirmRatesCard({ propertyId, status, lockedUntil, ratesProof, onDone }: {
  propertyId: string;
  status?: string | null;
  lockedUntil?: string | null;
  ratesProof: RatesProof;
  onDone: () => void;
}) {
  const styles = useStyles();
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ assessmentNumber: '', noticeAmount: '' });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'error' | 'success' | 'info'; text: string } | null>(null);

  if (status === 'staff_check') {
    return (
      <View style={styles.box}>
        <Ionicons name="time-outline" size={18} color={colors.warn} />
        <Text style={styles.boxText}>The council is checking your rates account and will let you know. Everything else for this property works now.</Text>
      </View>
    );
  }
  const locked = status === 'locked' && lockedUntil && new Date(lockedUntil) > new Date();
  if (locked) {
    return (
      <View style={styles.box}>
        <Ionicons name="lock-closed-outline" size={18} color={colors.danger} />
        <Text style={styles.boxText}>
          Rates check locked after too many attempts. Try again after {new Date(lockedUntil as string).toLocaleString('en-AU', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}, or contact the council.
        </Text>
      </View>
    );
  }

  const submit = async () => {
    setBusy(true); setMsg(null);
    try {
      const r = await portal.verifyPropertyRates(propertyId, f);
      if (r.ok) { setMsg({ kind: 'success', text: 'Thanks, your rates account is now available.' }); onDone(); }
      else { setMsg({ kind: 'info', text: r.message || 'The council will check your rates account.' }); onDone(); }
    } catch (e: any) { setMsg({ kind: 'error', text: e?.message || 'Could not check those details.' }); }
    finally { setBusy(false); }
  };

  return (
    <View style={styles.proof}>
      <Text style={styles.proofTitle}>See and pay your rates here</Text>
      <Text style={styles.proofBody}>
        {ratesProof === 'staff'
          ? 'The council confirms rates access itself. Ask them to check and they will let you know.'
          : ratesProof === 'assessment_only'
            ? 'Enter the assessment number from your rates notice to show the rates for this property.'
            : 'Enter the assessment number and the total from your latest rates notice. This keeps the owner’s rates private from anyone who only knows the address.'}
      </Text>
      <Banner kind={msg?.kind || 'error'}>{msg?.text}</Banner>
      {open || ratesProof === 'staff' ? (
        <>
          <RatesProofFields ratesProof={ratesProof} assessmentNumber={f.assessmentNumber} noticeAmount={f.noticeAmount}
            onChange={(p) => setF((s) => ({ ...s, ...p }))} />
          <Button title={ratesProof === 'staff' ? 'Ask the council to check' : 'Confirm my rates account'} busy={busy} onPress={submit} />
        </>
      ) : (
        <Button title="I have my rates notice" variant="ghost" onPress={() => setOpen(true)} />
      )}
    </View>
  );
}

const useStyles = makeStyles(() => ({
  choice: { flexDirection: 'row', alignItems: 'center', gap: 12, borderWidth: 1, borderColor: colors.line, borderRadius: radius.md, padding: spacing(3), backgroundColor: colors.white, minHeight: 56 },
  choiceOn: { borderColor: colors.brand, backgroundColor: colors.brandDim },
  choiceLabel: { color: colors.text, fontSize: fs(15), fontWeight: '700' },
  choiceSub: { color: colors.textDim, fontSize: fs(12.5), marginTop: 2 },
  box: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, backgroundColor: colors.warnBg, borderRadius: radius.md, padding: spacing(3), marginTop: spacing(3) },
  boxText: { flex: 1, color: colors.text, fontSize: fs(13), lineHeight: 18 },
  proof: { marginTop: spacing(3), borderTopWidth: 1, borderTopColor: colors.line, paddingTop: spacing(3) },
  proofTitle: { color: colors.text, fontSize: fs(15), fontWeight: '700' },
  proofBody: { color: colors.textDim, fontSize: fs(13), lineHeight: 18, marginTop: 4, marginBottom: spacing(3) },
  /* moved from inline styles (Styling R3) */
  gapBottom: { gap: 8, marginBottom: spacing(4) },
  fill: { flex: 1 },
  // Pressed look for the controls above (Styling R4).
  pressedFade: { opacity: 0.85 },
}));
