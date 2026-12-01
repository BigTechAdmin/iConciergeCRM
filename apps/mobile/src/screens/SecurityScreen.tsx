import React, { useCallback, useState } from 'react';
import { Linking, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { Ionicons } from '../components/icons';
import { colors, radius, spacing, type, makeStyles, fs } from '../theme';
import { Screen } from '../components/Screen';
import { Banner, Button, Card, Explainer, Field, Lede, Loading, SectionTitle } from '../components/ui';
import { StepUpPrompt, isStepUp, stepUpMessage } from '../components/StepUp';
import { portal } from '../api/portal';
import type { SecurityEvent, SecurityStatus } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import type { AppScreenProps } from '../navigation/types';

/* =============================================================================
 * SIGN-IN AND SECURITY — the three things a resident account could not do.
 *
 * A council asked how a resident completes multi-factor authentication when
 * they sign in to the resident app. The answer was that they could not: the
 * account carried a password and a lock-out counter, and every line of MFA in
 * this product was bound to a STAFF user. This screen is where the answer lives
 * for the resident, and it holds three things in the order they depend on each
 * other.
 *
 *   1. PROVE THE ADDRESS. The column recording a verified email has existed for
 *      a long time and nothing ever set it, so the council's rate notices, its
 *      one-time codes and its account recovery were all going to an address
 *      nobody had ever checked. It is first because everything below it is
 *      delivered to that address when the phone is gone.
 *
 *   2. A SECOND FACTOR THE RESIDENT CHOOSES. Optional, and the server says so
 *      in its own words rather than this screen claiming it: a council that
 *      demanded an authenticator app would turn every resident without a
 *      smartphone into a phone call or a counter visit, which is the thing this
 *      app exists to prevent.
 *
 *   3. WHAT THE ACCOUNT HAS DONE. A resident can read their own sign-ins,
 *      lock-outs and changes. It is here because the one question this feature
 *      has to be able to answer months later is "did somebody else get in", and
 *      the person best placed to notice is the one it happened to.
 *
 * WHAT THIS SCREEN NEVER SHOWS: the seed in a form that could be stored, a
 * recovery code after the moment it is minted, or any part of another person's
 * account. The recovery codes appear exactly once, which is why the screen says
 * so twice before they are dismissed.
 * ===========================================================================*/

/** The resident's own words for the events the server records. An event this
 *  does not know about is still SHOWN, under its raw name, because a security
 *  log with silent gaps is worse than one with an ugly line in it. */
const EVENT_LABEL: Record<string, string> = {
  sign_in: 'Signed in',
  sign_in_failed: 'A sign-in was refused',
  locked: 'Account locked after repeated attempts',
  sign_out: 'Signed out',
  password_changed: 'Password changed',
  email_verify_sent: 'A confirmation code was sent',
  email_verified: 'Email address confirmed',
  email_changed: 'Sign-in email address changed',
  mfa_enabled: 'Two-factor sign-in turned on',
  mfa_disabled: 'Two-factor sign-in turned off',
  mfa_failed: 'A two-factor code was refused',
  mfa_recovery_used: 'A recovery code was used',
  mfa_reset_by_staff: 'The council reset two-factor sign-in',
  password_reset_by_staff: 'The council gave you a new password',
  password_link_sent: 'The council emailed you a link to choose a password',
  password_set_by_link: 'Password chosen from an emailed link',
  stepped_up: 'Password re-entered before a protected action',
  step_up_failed: 'A password re-entry was refused',
};

function whenText(at: string): string {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return at;
  return d.toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export function SecurityScreen({ navigation }: AppScreenProps<'Security'>) {
  const styles = useStyles();
  const { account } = useAuth();
  const [status, setStatus] = useState<SecurityStatus | null>(null);
  const [history, setHistory] = useState<SecurityEvent[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  // Proving the address, and changing the one the account signs in with.
  const [codeSent, setCodeSent] = useState<{ to: string; minutes: number } | null>(null);
  const [verifyCode, setVerifyCode] = useState('');
  /* null when the resident is simply confirming the address the council already
     holds; a string once they have asked to change it. The two share the code
     box below because they are the same act from the resident's side: a code
     goes to an address, and typing it back proves they can read it. */
  const [newEmail, setNewEmail] = useState<string | null>(null);
  /* The server's own sentence when a change needs the password again. A change
     of sign-in address is one of the three acts it protects, because the next
     way back into the account goes to whatever address this ends up being. */
  const [stepUp, setStepUp] = useState<string | null>(null);

  // Turning the second factor on. `seed` is held only for as long as the
  // enrolment is on screen and is never written anywhere.
  const [seed, setSeed] = useState<{ secret: string; otpauth: string } | null>(null);
  const [enrolCode, setEnrolCode] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);

  // Turning it off, which needs the password rather than a tap.
  const [offPassword, setOffPassword] = useState<string | null>(null);
  /* A device that will not open an otpauth:// link must say so rather than
     doing nothing, and the key is sitting on the screen above anyway. */
  const [linkNote, setLinkNote] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setError(null);
      const [s, h] = await Promise.all([portal.security(), portal.securityHistory()]);
      setStatus(s);
      setHistory(Array.isArray(h) ? h : []);
    } catch (e: any) {
      setError(e?.message || 'Could not load your security settings.');
    }
  }, []);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const refresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };

  const run = async (fn: () => Promise<void>) => {
    setError(null); setNote(null); setBusy(true);
    try { await fn(); } catch (e: any) { setError(e?.message || 'That did not work.'); } finally { setBusy(false); }
  };

  /* ---- 1. The address ---------------------------------------------------- */
  const sendCode = () => run(async () => {
    try {
      const r = await portal.startEmailVerification(newEmail ? newEmail.trim() : undefined);
      setCodeSent({ to: r.to, minutes: r.expiresInMinutes });
      setVerifyCode('');
    } catch (e: any) {
      /* Not an error to display: the server is asking a question this screen
         can put to the resident. See components/StepUp.tsx. The address they
         typed stays where it is, and the send is simply tried again. */
      if (isStepUp(e)) { setStepUp(stepUpMessage(e)); return; }
      throw e;
    }
  });

  const confirmCode = () => run(async () => {
    const r = await portal.confirmEmailVerification(verifyCode);
    setCodeSent(null);
    setVerifyCode('');
    setNewEmail(null);
    setNote(r.changed
      ? `You now sign in with ${r.email}. Anywhere else you were signed in has been signed out.`
      : 'Your email address is confirmed.');
    await load();
  });

  /* ---- 2. The second factor ---------------------------------------------- */
  const beginEnrol = () => run(async () => {
    setSeed(await portal.mfaEnrol());
    setEnrolCode('');
  });

  const finishEnrol = () => run(async () => {
    const r = await portal.mfaEnrolConfirm(enrolCode);
    setSeed(null);
    setEnrolCode('');
    setRecoveryCodes(r.recoveryCodes || []);
    await load();
  });

  const turnOff = () => run(async () => {
    await portal.mfaDisable(offPassword || '');
    setOffPassword(null);
    setNote('Two-factor sign-in is off. You will sign in with your email and password only.');
    await load();
  });

  if (!status && !error) return <Screen title="Sign-in & Security"><Loading label="Loading your security settings" /></Screen>;

  return (
    <Screen title="Sign-in & Security" refreshing={refreshing} onRefresh={refresh}>
      <Lede>
        How you get into this account, and what has happened to it. Everything here is yours to turn on or leave alone.
      </Lede>
      <Banner kind="error">{error}</Banner>
      <Banner kind="success">{note}</Banner>

      {/* ---- The recovery codes, shown exactly once ------------------------
          Drawn above everything else and not dismissable by accident: this is
          the only moment these exist in a readable form, and a resident who
          scrolls past them has lost their way back into the account. */}
      {recoveryCodes && (
        <Card style={styles.recoveryCard}>
          <Text accessibilityRole="header" aria-level={2} style={styles.recoveryTitle}>Save these recovery codes now</Text>
          <Text style={styles.recoveryText}>
            This is the only time they are shown. Each one signs you in once, if you ever lose the phone with your
            authenticator app on it. Write them down, or keep them somewhere only you can reach.
          </Text>
          <View style={styles.codeGrid}>
            {recoveryCodes.map((c) => <Text key={c} style={styles.codeChip}>{c}</Text>)}
          </View>
          <Text style={styles.recoveryText}>
            If you lose them as well, the council can clear two-factor sign-in from your record after they have
            confirmed who you are.
          </Text>
          <Button title="I have saved them" onPress={() => setRecoveryCodes(null)} style={styles.top2} />
        </Card>
      )}

      {/* ---- 1. The email address ------------------------------------------ */}
      <SectionTitle>Your email address</SectionTitle>
      <Card>
        <View style={styles.row}>
          <Ionicons
            name={status?.emailVerified ? 'checkmark-circle' : 'alert-circle'}
            size={20}
            color={status?.emailVerified ? colors.success : colors.warn}
          />
          <View style={styles.fill}>
            <Text style={styles.rowTitle}>{status?.email || account?.email}</Text>
            <Text style={styles.rowSub}>
              {status?.emailVerified
                ? 'Confirmed. The council can send you notices and codes here.'
                : 'Not confirmed yet. Confirming it is how the council knows messages and codes reach you and not somebody else.'}
            </Text>
          </View>
        </View>

        {stepUp && (
          <StepUpPrompt
            reason={stepUp}
            onDone={() => { setStepUp(null); sendCode(); }}
            onCancel={() => setStepUp(null)}
          />
        )}

        {codeSent ? (
          <View style={styles.top3}>
            <Text style={styles.rowSub}>
              A six-digit code is on its way to {codeSent.to}. It is good for about {codeSent.minutes} minutes.
            </Text>
            {!!newEmail && (
              <Text style={styles.rowSub}>
                You will keep signing in with your current address until you type that code in, so a mistyped address
                cannot lock you out.
              </Text>
            )}
            <Field
              label="Confirmation code"
              required
              value={verifyCode}
              onChangeText={setVerifyCode}
              keyboardType="number-pad"
              autoComplete="one-time-code"
              placeholder="000000"
              onSubmitEditing={confirmCode}
            />
            <Button title="Confirm" onPress={confirmCode} busy={busy} />
            <Pressable accessibilityRole="button" onPress={sendCode} style={styles.linkRow}>
              <Text style={styles.link}>Send another code</Text>
            </Pressable>
            <Pressable accessibilityRole="button" onPress={() => { setCodeSent(null); setVerifyCode(''); setNewEmail(null); }} style={styles.linkRow}>
              <Text style={styles.link}>Cancel</Text>
            </Pressable>
          </View>
        ) : newEmail !== null ? (
          /* ---- CHANGING THE ADDRESS THE ACCOUNT SIGNS IN WITH --------------
             The code goes to the NEW address and the account keeps the old one
             until it comes back, which is the whole design: proving they can
             read the new address, without letting a typo take the account away
             from them in the meantime. */
          <View style={styles.top3}>
            <Field
              label="New email address"
              required
              value={newEmail}
              onChangeText={setNewEmail}
              autoCapitalize="none"
              keyboardType="email-address"
              autoComplete="email"
              placeholder="you@example.com"
              onSubmitEditing={sendCode}
            />
            <Button title="Send a code to that address" onPress={sendCode} busy={busy} />
            <Pressable accessibilityRole="button" onPress={() => setNewEmail(null)} style={styles.linkRow}>
              <Text style={styles.link}>Keep my current address</Text>
            </Pressable>
          </View>
        ) : (
          <View style={styles.top3}>
            {!status?.emailVerified && <Button title="Send me a code" onPress={sendCode} busy={busy} />}
            {/* OFFERED WHETHER OR NOT THE ADDRESS IS CONFIRMED, because a
                resident whose address is already confirmed is exactly the one
                who may have changed jobs or left an internet provider, and
                until this control existed the screen explained how to change
                the address and then offered no way to do it. */}
            <Pressable accessibilityRole="button" onPress={() => { setNewEmail(''); setNote(null); setError(null); }} style={styles.linkRow}>
              <Text style={styles.link}>Change the email I sign in with</Text>
            </Pressable>
          </View>
        )}

        <Explainer summary="Why the council asks you to confirm it">
          <Text style={styles.explainText}>
            Your rate notices, your receipts and the code that gets you back into this account all go to this address.
            Confirming it proves the address reaches you, so none of that is being sent somewhere nobody is reading.
          </Text>
          <Text style={styles.explainText}>
            To change the address you sign in with, the council asks for your password first, and sends the code to the
            new address while your account keeps the old one. A mistyped address cannot lock you out that way.
          </Text>
        </Explainer>
      </Card>

      {/* ---- 2. Two-factor sign-in ----------------------------------------- */}
      <SectionTitle>Two-factor sign-in</SectionTitle>
      <Card>
        <View style={styles.row}>
          <Ionicons name={status?.enabled ? 'lock-closed' : 'lock-open'} size={20} color={status?.enabled ? colors.success : colors.textDim} />
          <View style={styles.fill}>
            <Text style={styles.rowTitle}>{status?.enabled ? 'On' : 'Off'}</Text>
            <Text style={styles.rowSub}>
              {status?.enabled
                ? `When you sign in, you will be asked for a code from your authenticator app as well as your password. ${status.recoveryCodesLeft} recovery code${status.recoveryCodesLeft === 1 ? '' : 's'} left.`
                : status?.note || 'Two-factor sign-in is yours to turn on. The council does not require it.'}
            </Text>
          </View>
        </View>

        {/* Enrolment, step by step and on this one screen. */}
        {seed ? (
          <View style={styles.top3}>
            <Text style={styles.rowSub}>
              In your authenticator app, add an account and type this key in. Then type the six digits it shows you,
              so the council knows the app and this account agree.
            </Text>
            {/* Grouped in fours. It is a thirty-two character key being copied
                by hand off one screen into another, which is where enrolment is
                actually lost, and an unbroken run of thirty-two characters is
                the hardest possible way to do that. The value itself is
                unchanged: authenticator apps ignore spaces. */}
            <Text selectable style={styles.seed}>{seed.secret.replace(/(.{4})/g, '$1 ').trim()}</Text>
            {/* ---- OR DO NOT TYPE IT AT ALL --------------------------------
                An otpauth:// link hands the key straight to the authenticator
                app on this phone, which is the difference between four taps and
                copying thirty-two characters between two apps. Offered rather
                than relied on: it is a link only an authenticator app claims,
                so on a desktop browser, or a phone with none installed, nothing
                opens. That is why the key stays on screen above it and why a
                refusal to open says so. */}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Open my authenticator app and add this account"
              onPress={() => {
                setLinkNote(null);
                Linking.openURL(seed.otpauth).catch(() =>
                  setLinkNote('This device did not open an authenticator app. Add the account by typing the key above into it.'));
              }}
              style={styles.linkRow}
            >
              <Text style={styles.link}>Open my authenticator app instead of typing this</Text>
            </Pressable>
            <Banner kind="info">{linkNote}</Banner>
            <Text style={styles.rowSub}>
              Google Authenticator, Microsoft Authenticator, Authy, 1Password and the authenticator built into most
              phones will all take this key.
            </Text>
            <Field
              label="Code from your app"
              required
              value={enrolCode}
              onChangeText={setEnrolCode}
              keyboardType="number-pad"
              autoComplete="one-time-code"
              placeholder="000000"
              onSubmitEditing={finishEnrol}
            />
            <Button title="Turn on two-factor sign-in" onPress={finishEnrol} busy={busy} />
            <Pressable accessibilityRole="button" onPress={() => { setSeed(null); setEnrolCode(''); }} style={styles.linkRow}>
              <Text style={styles.link}>Not now</Text>
            </Pressable>
          </View>
        ) : offPassword !== null ? (
          <View style={styles.top3}>
            <Text style={styles.rowSub}>
              Turning this off makes your password the only thing between somebody else and this account. Type your
              password to confirm it is you.
            </Text>
            <Field
              label="Your password"
              required
              value={offPassword}
              onChangeText={setOffPassword}
              secureTextEntry
              autoComplete="current-password"
              onSubmitEditing={turnOff}
            />
            <Button title="Turn it off" onPress={turnOff} busy={busy} />
            <Pressable accessibilityRole="button" onPress={() => setOffPassword(null)} style={styles.linkRow}>
              <Text style={styles.link}>Keep it on</Text>
            </Pressable>
          </View>
        ) : status?.enabled ? (
          <Pressable accessibilityRole="button" onPress={() => setOffPassword('')} style={styles.linkRow}>
            <Text style={styles.link}>Turn off two-factor sign-in</Text>
          </Pressable>
        ) : (
          <Button title="Set up two-factor sign-in" onPress={beginEnrol} busy={busy} style={styles.top3} />
        )}

        <Explainer summary="What this protects, and what it costs you">
          <Text style={styles.explainText}>
            With it on, somebody who learns your password still cannot sign in: they would also need the phone in your
            pocket. With it off, your password is the whole of it.
          </Text>
          <Text style={styles.explainText}>
            What it costs is one extra step each time you sign in, and the need to keep your recovery codes somewhere
            safe. The council does not require this of anybody, and nothing in the app is closed to you without it.
          </Text>
        </Explainer>
      </Card>

      {/* ---- 3. What the account has done ---------------------------------- */}
      <SectionTitle>Recent activity on your account</SectionTitle>
      <Card>
        {history && history.length ? (
          history.slice(0, 20).map((e, i) => (
            <View key={`${e.at}-${i}`} style={[styles.eventRow, i > 0 && styles.eventRowNext]}>
              <Text style={styles.eventLabel}>{EVENT_LABEL[e.event] || e.event}</Text>
              <Text style={styles.eventWhen}>{whenText(e.at)}</Text>
              {!!e.detail && <Text style={styles.rowSub}>{e.detail}</Text>}
            </View>
          ))
        ) : (
          <Text style={styles.rowSub}>Nothing recorded yet. Sign-ins and changes to this account will appear here.</Text>
        )}
        <Explainer summary="What is recorded, and what is not">
          <Text style={styles.explainText}>
            This records that something happened and when. It never holds what you typed: not your password, not a
            code, not the content of anything you have sent the council.
          </Text>
          <Text style={styles.explainText}>
            If you see a sign-in here that was not you, change your password and tell the council.
          </Text>
        </Explainer>
      </Card>
    </Screen>
  );
}

const useStyles = makeStyles(() => ({
  row: { flexDirection: 'row', gap: spacing(3), alignItems: 'flex-start' },
  rowTitle: { ...type.body, color: colors.text, fontWeight: '700' },
  rowSub: { color: colors.textDim, fontSize: fs(13), lineHeight: 19, marginTop: 2 },
  link: { color: colors.brand, fontWeight: '700' },
  // 44, because react-native-web ignores hitSlop and these are real controls.
  linkRow: { minHeight: 44, justifyContent: 'center', paddingVertical: 4, marginTop: spacing(2) },
  explainText: { color: colors.text, fontSize: fs(13), lineHeight: 19, marginBottom: spacing(2) },
  seed: {
    ...(Platform.OS === 'web' ? { fontFamily: 'monospace' as any } : {}),
    fontSize: fs(16), letterSpacing: 2, color: colors.text, backgroundColor: colors.brandDim,
    borderRadius: radius.sm, paddingHorizontal: 12, paddingVertical: 10, marginVertical: spacing(2),
  },
  recoveryCard: { borderWidth: 2, borderColor: colors.brand },
  recoveryTitle: { ...type.h2, color: colors.text, marginBottom: 6 },
  recoveryText: { color: colors.text, fontSize: fs(13), lineHeight: 19, marginBottom: spacing(2) },
  codeGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: spacing(2) },
  codeChip: {
    ...(Platform.OS === 'web' ? { fontFamily: 'monospace' as any } : {}),
    fontSize: fs(15), letterSpacing: 1.5, color: colors.text, backgroundColor: colors.brandDim,
    borderRadius: radius.sm, paddingHorizontal: 10, paddingVertical: 8,
  },
  eventRow: { paddingVertical: spacing(2) },
  eventRowNext: { borderTopWidth: 1, borderTopColor: colors.line },
  eventLabel: { ...type.body, color: colors.text },
  eventWhen: { color: colors.textDim, fontSize: fs(12.5), marginTop: 1 },
  /* moved from inline styles (Styling R3) */
  top2: { marginTop: spacing(2) },
  fill: { flex: 1 },
  top3: { marginTop: spacing(3) },
}));
