import React, { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, spacing, makeStyles, fs } from '../theme';
import { Banner, Button, Field, Lede } from '../components/ui';
import { PasswordStrength } from '../components/PasswordStrength';
import { portal } from '../api/portal';
import { useAuth } from '../auth/AuthContext';
import type { PasswordVerdict } from '../api/types';

/* =============================================================================
 * "Choose your password", opened from the one-time link a council officer
 * emailed (portal-password/password-link.service.ts on the server).
 *
 * Shown in place of everything else while a link is being used, signed in or
 * not, because the link is for the account it was sent to and not
 * necessarily for whoever is signed in on this device. On success any session
 * on this device is ended too, since the server has signed the account out
 * everywhere, and the resident goes to the sign-in screen with their email
 * already known.
 * ===========================================================================*/
export function SetPasswordScreen({ token, onFinished }: { token: string; onFinished: () => void }) {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const { token: session, signOut } = useAuth();
  const [checking, setChecking] = useState(true);
  const [email, setEmail] = useState<string | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [verdict, setVerdict] = useState<PasswordVerdict | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [doneEmail, setDoneEmail] = useState<string | null>(null);

  useEffect(() => {
    if (Platform.OS === 'web') {
      const doc = (globalThis as any)?.document;
      if (doc) doc.title = 'Choose your password, Council services';
    }
    portal.passwordLinkCheck(token)
      .then((r) => { setEmail(r.email); setLinkError(null); })
      .catch((e: any) => setLinkError(e?.message || 'This link is not valid. Ask the council to send you a new one.'))
      .finally(() => setChecking(false));
  }, [token]);

  const submit = async () => {
    setError(null);
    if (!password) return setError('Choose a password.');
    if (verdict && !verdict.ok) return setError(verdict.message || 'Choose a different password.');
    if (password !== confirm) return setError('The two passwords don’t match.');
    setBusy(true);
    try {
      const r = await portal.passwordLinkUse(token, password);
      setPassword(''); setConfirm('');
      if (session) { try { await signOut(); } catch { /* the server has already ended it */ } }
      setDoneEmail(r.email);
    } catch (e: any) {
      setError(e?.message || 'Your password could not be set.');
    } finally {
      setBusy(false);
    }
  };

  let body: React.ReactNode;
  if (checking) {
    body = <Lede>Checking your link…</Lede>;
  } else if (doneEmail) {
    body = <>
      <Banner kind="success">Your password is set. Sign in with {doneEmail} and the password you just chose.</Banner>
      <Button title="Go to sign in" onPress={onFinished} />
    </>;
  } else if (linkError) {
    body = <>
      <Banner kind="error">{linkError}</Banner>
      <Button title="Go to sign in" onPress={onFinished} />
    </>;
  } else {
    body = <>
      <Lede>Choose the password you will use to sign in to the resident app{email ? ` as ${email}` : ''}. This link works once.</Lede>
      <Banner kind="error">{error}</Banner>
      <Field label="New password" required value={password} onChangeText={setPassword} secureTextEntry autoComplete="new-password" placeholder="A few unrelated words" />
      <PasswordStrength password={password} identifiers={[]} onVerdict={setVerdict} />
      <Field label="Confirm new password" required value={confirm} onChangeText={setConfirm} secureTextEntry autoComplete="new-password" placeholder="Re-enter your password" onSubmitEditing={submit} />
      <Button title="Set my password" onPress={submit} busy={busy} />
    </>;
  }

  return (
    <View style={styles.root}>
      <View style={[styles.header, { paddingTop: insets.top + 14 }]}>
        <Text accessibilityRole="header" aria-level={1} style={styles.headerTitle}>Choose your password</Text>
      </View>
      <KeyboardAvoidingView style={styles.fill} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView role="main" contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + spacing(8) }]} keyboardShouldPersistTaps="handled">
          {body}
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}

/** Reads `#setPassword=<token>` from the address once, and takes it out of the
 *  address bar straight away so a reload or a shared screenshot does not carry
 *  it. A fragment, not a query string, so the token never reaches a server. */
export function takeSetPasswordToken(): string | null {
  if (Platform.OS !== 'web') return null;
  try {
    const loc: any = (globalThis as any)?.window?.location;
    const hash = String(loc?.hash || '');
    const m = hash.match(/(?:^#|&)setPassword=([A-Za-z0-9_-]+)/);
    if (!m) return null;
    try { (globalThis as any).window.history.replaceState({}, '', `${loc.pathname}${loc.search}`); } catch { /* cosmetic */ }
    return m[1];
  } catch { return null; }
}

const useStyles = makeStyles(() => ({
  root: { flex: 1, backgroundColor: colors.bg },
  header: { backgroundColor: colors.brand, alignItems: 'center', paddingHorizontal: 8, paddingBottom: 14 },
  headerTitle: { color: colors.onBrand, fontSize: fs(18), fontWeight: '700' },
  body: { padding: spacing(5), gap: 2 },
  /* moved from inline styles (Styling R3) */
  fill: { flex: 1 },
}));
