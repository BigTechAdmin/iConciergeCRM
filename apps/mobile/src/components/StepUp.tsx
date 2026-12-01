import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { colors, radius, spacing, type, makeStyles, fs } from '../theme';
import { Banner, Button, Field } from './ui';
import { ApiError } from '../api/client';
import { portal } from '../api/portal';

/* =============================================================================
 * "PROVE IT IS STILL YOU" — the prompt, and the one rule for using it.
 *
 * Most of what a resident does in this app is read their own information and
 * report a pothole. Three things are different in kind: changing the email the
 * account signs in with, pointing a direct debit at a bank account, and paying.
 * A session that has been open on a kitchen table since last Tuesday should not
 * be enough for those on its own, so the server refuses them unless the session
 * was re-authenticated recently, and says so in a way the app can act on:
 *
 *     403  { message, stepUpRequired: true, action: 'direct-debit' }
 *
 * THE RULE: that refusal is not an error to display. It is a question, and the
 * only honest answer is to ask it. A screen that catches it and prints the
 * message has turned a two-second password box into a dead end, and the
 * resident has no way of knowing that typing the same thing again would work.
 *
 * So `isStepUp(e)` tells the two 403s apart — this one from "that is not
 * yours", which IS a wall — and `<StepUpPrompt>` asks, and calls back so the
 * screen can simply try again. Nothing here holds a password for longer than
 * the moment it is sent, and nothing is stored on the device.
 * ===========================================================================*/

/** Is this refusal the answerable kind? */
export function isStepUp(e: any): boolean {
  return e instanceof ApiError && e.status === 403 && (e as any).body?.stepUpRequired === true;
}

/** What the server said the resident was trying to do, for the sentence. */
export function stepUpMessage(e: any): string {
  return (e as any)?.body?.message || (e as any)?.message
    || 'Please confirm your password before going on.';
}

export function StepUpPrompt({ reason, onDone, onCancel }: {
  /** The server's own sentence, which names the act. Never invented here: the
   *  list of protected acts lives on the server and this screen must not be
   *  able to disagree with it. */
  reason: string;
  /** Called once the session is elevated. The caller retries what it was doing. */
  onDone: () => void;
  onCancel: () => void;
}) {
  const styles = useStyles();
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [canUseCode, setCanUseCode] = useState(false);
  const [minutes, setMinutes] = useState(10);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /* Which second factor this resident actually has is the server's answer, not
     a guess: a resident with no authenticator must never be shown a box asking
     for a code from one. */
  useEffect(() => {
    let live = true;
    portal.stepUpState()
      .then((s) => { if (live) { setCanUseCode(!!s.canUseCode); setMinutes(Number(s.goodForMinutes) || 10); } })
      .catch(() => { /* the password box alone is always offered */ });
    return () => { live = false; };
  }, []);

  const submit = async () => {
    setError(null);
    setBusy(true);
    try {
      await portal.stepUp(canUseCode && code.trim() ? { code: code.trim() } : { password });
      setPassword(''); setCode('');
      onDone();
    } catch (e: any) {
      setError(e?.message || 'That was not accepted.');
      setPassword(''); setCode('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.card}>
      <Text accessibilityRole="header" aria-level={2} style={styles.title}>Confirm it is you</Text>
      <Text style={styles.body}>{reason}</Text>
      <Text style={styles.body}>
        You are signed in already. This is asked once more because of what you are about to do, and it lasts about
        {' '}{minutes} minutes.
      </Text>
      <Banner kind="error">{error}</Banner>
      <Field
        label="Your password"
        required
        value={password}
        onChangeText={setPassword}
        secureTextEntry
        autoComplete="current-password"
        onSubmitEditing={submit}
      />
      {canUseCode && (
        <Field
          label="Or a code from your authenticator app"
          value={code}
          onChangeText={setCode}
          keyboardType="number-pad"
          autoComplete="one-time-code"
          placeholder="000000"
          onSubmitEditing={submit}
        />
      )}
      <Button title="Confirm" onPress={submit} busy={busy} />
      <Button title="Cancel" variant="ghost" onPress={onCancel} style={styles.top2} />
    </View>
  );
}

const useStyles = makeStyles(() => ({
  card: {
    backgroundColor: colors.card, borderRadius: radius.lg, padding: spacing(4),
    borderWidth: 2, borderColor: colors.brand, marginBottom: spacing(4),
  },
  title: { ...type.h2, color: colors.text, marginBottom: 6 },
  body: { color: colors.text, fontSize: fs(13), lineHeight: 19, marginBottom: spacing(2) },
  /* moved from inline styles (Styling R3) */
  top2: { marginTop: spacing(2) },
}));
