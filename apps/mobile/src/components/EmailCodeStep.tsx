import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, spacing, type, makeStyles, fs } from '../theme';
import { Banner, Button, Field } from './ui';
import { useAuth } from '../auth/AuthContext';
import type { EmailVerification, MfaChallenge } from '../api/types';

/* =============================================================================
 * CONFIRM YOUR EMAIL ADDRESS (crm-2026-11-05c).
 *
 * Shown after sign-up, and at sign-in for an account whose address has not
 * been confirmed, when the council requires it. There is no session until the
 * six digits come back right. Used by both the sign-up and the sign-in screens
 * so the step reads the same wherever a resident meets it.
 * ========================================================================== */
export function EmailCodeStep({ verify, onMfa, onBack }: {
  verify: EmailVerification;
  /** The account also has a second factor: hand over to that step. */
  onMfa: (c: MfaChallenge) => void;
  onBack: () => void;
}) {
  const styles = useStyles();
  const { confirmEmail, resendEmail } = useAuth();
  const [v, setV] = useState(verify);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const ERR = React.useId();

  const submit = async () => {
    setError(null); setNote(null);
    if (!/^\d{6}$/.test(code.replace(/\s/g, ''))) { setError('Type the 6-digit code from the email.'); return; }
    setBusy(true);
    try { const mfa = await confirmEmail(v.verifyTicket, code); if (mfa) onMfa(mfa); }
    catch (e: any) { setError(e?.message || 'That code was not accepted.'); setCode(''); }
    finally { setBusy(false); }
  };
  const resend = async () => {
    setError(null); setNote(null); setBusy(true);
    try {
      const next = await resendEmail(v.verifyTicket);
      if (next) { setV(next); setNote(`A new code is on its way to ${next.to}.`); }
      else setNote('Your email address is already confirmed. Go back and sign in.');
    } catch (e: any) { setError(e?.message || 'A new code could not be sent.'); }
    finally { setBusy(false); }
  };

  return (
    <View>
      <Text accessibilityRole="header" aria-level={2} style={styles.title}>Confirm your email address</Text>
      <Text style={styles.text}>{v.message} We sent it to {v.to}. It can take a minute or two, and it may be in your junk folder.</Text>
      <Banner kind="error" nativeID={ERR}>{error}</Banner>
      <Banner kind="success">{note}</Banner>
      <Field label="6-digit code" required invalid={!!error} describedBy={error ? ERR : undefined}
        value={code} onChangeText={(t) => setCode(t.replace(/[^\d]/g, '').slice(0, 6))}
        keyboardType="number-pad" autoComplete="one-time-code" placeholder="000000" onSubmitEditing={submit} />
      <Button title="Confirm and continue" onPress={submit} busy={busy} />
      <Pressable accessibilityRole="button" onPress={busy ? undefined : resend} disabled={!!busy}
        accessibilityState={{ disabled: !!busy }} aria-disabled={busy ? true : undefined}
        style={({ pressed }) => [styles.row, busy ? styles.off : pressed && styles.pressedFade]}>
        <Text style={styles.link}>Send me a new code</Text>
      </Pressable>
      <Pressable accessibilityRole="button" onPress={onBack} style={({ pressed }) => [styles.row, pressed && styles.pressedFade]}>
        <Text style={styles.link}>Back to sign in</Text>
      </Pressable>
    </View>
  );
}

const useStyles = makeStyles(() => ({
  title: { ...(type.h3 as any), color: colors.text, marginBottom: spacing(2) },
  text: { color: colors.text, fontSize: fs(14), lineHeight: 20, marginBottom: spacing(3) },
  row: { minHeight: 44, justifyContent: 'center', paddingVertical: 4 },
  link: { color: colors.brandLight, fontSize: fs(15), textDecorationLine: 'underline' },
  // Pressed look for the controls above (Styling R4).
  pressedFade: { opacity: 0.85 },
  off: { opacity: 0.55 },
}));
