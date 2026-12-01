import React, { useState } from 'react';
import { noTranslate } from '../i18n/noTranslate';
import { KeyboardAvoidingView, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '../components/icons';
import { colors, radius, spacing, type, makeStyles, fs } from '../theme';
import { Banner, Button, Field } from '../components/ui';
import { useAuth } from '../auth/AuthContext';
import { COUNCIL_CODE, COUNCIL_NAME, LOGO_URL } from '../config';
import { councilContact, telHref } from '../util/councilContact';
import { DccLogo } from '../components/DccLogo';
import type { AuthScreenProps } from '../navigation/types';
import { EmailCodeStep } from '../components/EmailCodeStep';
import type { EmailVerification } from '../api/types';
import { LanguageChoice } from '../components/LanguageChoice';

/**
 * How this screen refers to the council in a sentence.
 *
 * It used to be the constant `'Digital City Council'` — the DEMO tenant's name,
 * hardcoded, and printed on the most brand-visible screen in the product to
 * every resident of every council that installs it. It is now whatever the
 * council configured (brand.json → /lgerp-config.js → config.ts), and when they
 * have configured nothing it is "your council", which is true everywhere.
 *
 * Note where this screen's brand CANNOT come from: the API. This is the
 * signed-out screen, and `GET /api/portal/app-config` needs a portal token, so
 * a resident staring at the sign-in page has no session with which to ask. That
 * is exactly why the colour and the name arrive from the static server instead.
 */
const COUNCIL_LABEL = COUNCIL_NAME || 'your council';



export function SignInScreen({ navigation }: AuthScreenProps<'SignIn'>) {
  const styles = useStyles();
  const { signIn, completeMfa, sessionExpired } = useAuth();
  const insets = useSafeAreaInsets();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /* ---- THE SECOND STEP, WHEN THERE IS ONE -----------------------------------
   * A resident who has turned two-factor on gets a challenge back instead of a
   * session, and this holds it. It stays on THIS screen rather than becoming a
   * route of its own for two reasons: a challenge in a navigation parameter is
   * a credential written into the browser's history on the web build, and going
   * "back" out of a half-finished sign-in has to land somewhere sensible, which
   * is the password box it came from and nowhere else. */
  const [challenge, setChallenge] = useState<string | null>(null);
  /* The council requires the email address confirmed first (crm-2026-11-05c). */
  const [verify, setVerify] = useState<EmailVerification | null>(null);
  const [code, setCode] = useState('');
  const [codeMinutes, setCodeMinutes] = useState(5);
  const [useRecovery, setUseRecovery] = useState(false);
  // "Forgotten your password?" opens an explanation rather than a form, because
  // there IS no self-service reset — see the panel below.
  const [showForgot, setShowForgot] = useState(false);
  /* How to reach this council, from their own configuration. Read here rather
     than at module scope because it is only ever drawn inside the disclosure
     below, and an empty answer is a real one: a council that has filled nothing
     in gets the paragraphs and no buttons. */
  const contact = councilContact();
  /* A dialler or a mail app that refuses to open must not be a dead end and
     must not be silent. It gets a message of its own rather than borrowing the
     sign-in error, because that one marks BOTH boxes as invalid — "incorrect
     email or password" is about the pair — and a phone that will not dial says
     nothing about what was typed. It is shown in its own Banner inside the
     disclosure, which is open before the button can be pressed, so the live
     region is already being watched when the message lands (WCAG 4.1.3). The
     detail is repeated in it, because a number a resident can read is still a
     number they can key in. */
  const [linkError, setLinkError] = useState<string | null>(null);
  const openLink = (url: string, fallback: string) => {
    setLinkError(null);
    Linking.openURL(url).catch(() => setLinkError(`This device could not open that for you. ${fallback}`));
  };
  /* The id the error banner carries, so both boxes can point at it with
   * aria-describedby, and the id of the panel the disclosure below opens.
   * Per-instance rather than constants: React Navigation keeps the screen you
   * came from mounted underneath, so a fixed id could appear twice in one
   * document and aria-describedby would resolve to whichever came first. */
  const ERROR_ID = React.useId();
  const FORGOT_PANEL_ID = React.useId();

  // The sign-in screen has no AppHeader to set the document title, so it sets
  // its own. Without it the browser tab and the screen reader both announce the
  // route identifier "SignIn" (WCAG 2.4.2).
  React.useEffect(() => {
    if (Platform.OS !== 'web') return;
    const doc = (globalThis as any)?.document;
    if (doc) doc.title = 'Sign in — Council services';
  }, []);

  const submit = async () => {
    setError(null);
    setBusy(true);
    try {
      const needsCode: any = await signIn(email, password);
      if (needsCode?.verificationRequired) { setVerify(needsCode); return; }
      if (needsCode) {
        setChallenge(needsCode.challenge);
        setCodeMinutes(Number(needsCode.expiresInMinutes) || 5);
        setCode('');
        setUseRecovery(false);
      }
    } catch (e: any) {
      setError(e?.message || 'Could not sign in.');
    } finally {
      setBusy(false);
    }
  };

  const submitCode = async () => {
    setError(null);
    setBusy(true);
    try {
      await completeMfa(challenge!, code);
    } catch (e: any) {
      /* The code was wrong, or the challenge has run out. Both are answerable
         here, so neither throws the resident back to the password box: the
         second message says what to do instead of just what failed. */
      setError(e?.message || 'That code was not accepted.');
      setCode('');
    } finally {
      setBusy(false);
    }
  };

  /** Back out of the code step, which has to clear the challenge with it: a
   *  challenge left in state after the resident has gone back is a credential
   *  sitting in memory for no reason. */
  const cancelCode = () => {
    setChallenge(null);
    setCode('');
    setPassword('');
    setError(null);
  };

  /* ---- "Contact the council" with no way to contact them -------------------
   * The paragraphs that open each panel below tell a locked-out resident to
   * ring the council, and this screen is the one place in the app where they
   * cannot go and look the number up: the Contact screen is behind sign-in,
   * which is precisely what they cannot get past. So the details come to them,
   * from the council's own configuration (util/councilContact.ts), never
   * written into this file, and drawn only where the council has given one,
   * because a placeholder number on a council's app is worse than no number:
   * somebody rings it.
   *
   * Held in a variable because there are now TWO ways to be locked out of this
   * screen — a forgotten password, and a second factor whose phone is gone —
   * and both end at the same counter. Sized with a real minHeight rather than a
   * hitSlop, which react-native-web ignores entirely (WCAG 2.5.8).
   */
  const councilContactBlock = (
    <>
      {!!contact.phone && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Call ${COUNCIL_LABEL} on ${contact.phone}`}
          accessibilityHint="Calls the council."
          onPress={() => openLink(telHref(contact.phone!), `The number is ${contact.phone}.`)}
          style={({ pressed }) => [styles.contactBtn, pressed && styles.pressed]}
        >
          <Ionicons name="call" size={16} color={colors.brand} />
          <Text style={styles.contactBtnText}>Call {contact.phone}</Text>
        </Pressable>
      )}
      {!!contact.email && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Email ${COUNCIL_LABEL} at ${contact.email}`}
          accessibilityHint="Opens a new email to the council."
          onPress={() => openLink(`mailto:${contact.email}`, `The address is ${contact.email}.`)}
          style={({ pressed }) => [styles.contactBtn, pressed && styles.pressed]}
        >
          <Ionicons name="mail" size={16} color={colors.brand} />
          <Text style={styles.contactBtnText}>{contact.email}</Text>
        </Pressable>
      )}
      {!!contact.hours && <Text style={styles.forgotText}>Open {contact.hours}.</Text>}
      {/* Unconditional, like every Banner in this app. */}
      <Banner kind="error">{linkError}</Banner>
    </>
  );

  return (
    <View style={styles.root}>
      <KeyboardAvoidingView style={styles.fill} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView role="main" contentContainerStyle={[styles.body, { paddingTop: insets.top + spacing(10), paddingBottom: insets.bottom + spacing(8) }]} keyboardShouldPersistTaps="handled">
          {/* Their logo when they have given us one, otherwise the badge. Never
              another council's wordmark — see components/DccLogo.tsx. */}
          {LOGO_URL ? (
            <View style={styles.logoWrap}><DccLogo size={64} /></View>
          ) : (
            <View style={styles.brandMark}>
              <Ionicons name="business" size={34} color={colors.onBrand} />
            </View>
          )}
          {/* ---- The one heading on the app's front door ---------------------
              This screen and Register are the only two a person who is not
              signed in can reach, and they are the two the resident app's own
              heading fix missed: it went into AppHeader, and neither of these
              screens has an AppHeader. Measured on the running build, the
              accessibility tree for the sign-in screen contained NO heading of
              any level — the council's name was styled as a heading and was one
              more run of text to a screen reader. */}
          <Text accessibilityRole="header" aria-level={1} style={styles.brandTitle} {...noTranslate()}>{COUNCIL_NAME || 'Council services'}</Text>
          <Text style={styles.brandSub}>Your council concierge, ready when you are</Text>

          <View style={styles.cardArea}>
            {/* The session ended under them rather than at their request. Say
                so, because arriving back at sign-in with no explanation reads as
                the app having lost their work.

                What it must NOT do is imply their work survived. The old wording
                said "nothing you had already submitted is affected", which
                invites the reading that anything typed is still waiting behind
                this screen. For a dropped connection that is true; for a session
                ending it is not, because the whole signed-in app unmounts and
                every wizard's state goes with it. A resident who was three steps
                into a report, and read that, signs back in expecting to carry on
                and finds a blank form. So it now says the two things that are
                actually true and separable: what was submitted is safe on the
                council's side, and anything still being typed will have to be
                started again. (Genuinely keeping those drafts across a sign-out
                is a larger change, and belongs in the wizards, not here.) */}
            {sessionExpired && !error && !challenge && (
              <Banner kind="info">You were signed out because your session expired. Anything you had already submitted is safe with the council. Please sign in again, and start again anything you were part way through filling in.</Banner>
            )}
            {/* ---- THE SECOND STEP ---------------------------------------
                Shown only to a resident who turned two-factor on themselves.
                The password was right; this is the other half, and until it
                comes back right there is no session. */}
            {verify && !challenge ? (
              <EmailCodeStep verify={verify}
                onMfa={(c) => { setVerify(null); setChallenge(c.challenge); setCodeMinutes(Number(c.expiresInMinutes) || 5); setCode(''); setUseRecovery(false); }}
                onBack={() => { setVerify(null); setPassword(''); setError(null); }} />
            ) : challenge ? (
              <>
                <Text accessibilityRole="header" aria-level={2} style={styles.stepTitle}>Enter your code</Text>
                <Text style={styles.stepText}>
                  {useRecovery
                    ? 'Type one of the recovery codes you saved when you turned on two-factor sign-in. Each one works once.'
                    : `Open your authenticator app and type the six-digit code it is showing for ${COUNCIL_LABEL}.`}
                </Text>
                <Banner kind="error" nativeID={ERROR_ID}>{error}</Banner>
                <Field
                  label={useRecovery ? 'Recovery code' : 'Six-digit code'}
                  required
                  invalid={!!error}
                  describedBy={error ? ERROR_ID : undefined}
                  value={code}
                  onChangeText={setCode}
                  autoCapitalize="none"
                  keyboardType={useRecovery ? 'default' : 'number-pad'}
                  // one-time-code lets a phone offer the code straight from the
                  // message or the password manager, which is the difference
                  // between typing six digits and switching apps to read them.
                  autoComplete="one-time-code"
                  placeholder={useRecovery ? 'From your saved list' : '000000'}
                  onSubmitEditing={submitCode}
                />
                <Button title="Sign in" onPress={submitCode} busy={busy} />
                <Text style={styles.stepNote}>
                  This step expires in about {codeMinutes} minute{codeMinutes === 1 ? '' : 's'}. If it does, sign in again and a new one starts.
                </Text>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => { setUseRecovery((r) => !r); setCode(''); setError(null); }}
                  style={styles.forgotRow}
                >
                  <Text style={styles.link}>
                    {useRecovery ? 'Use my authenticator app instead' : 'I do not have my phone: use a recovery code'}
                  </Text>
                </Pressable>
                {/* A resident who cannot produce either must not be left on a
                    screen with one box and no way off it. Staff can clear the
                    second factor from the customer record, and the panel below
                    is where the phone number already lives. */}
                <Pressable
                  accessibilityRole="button"
                  aria-expanded={showForgot}
                  aria-controls={showForgot ? FORGOT_PANEL_ID : undefined}
                  onPress={() => setShowForgot((s) => !s)}
                  style={styles.forgotRow}
                >
                  <Text style={styles.link}>Lost both? Ask the council to reset it</Text>
                </Pressable>
                {showForgot && (
                  <View nativeID={FORGOT_PANEL_ID} style={styles.forgotPanel}>
                    <Text style={styles.forgotText}>
                      Two-factor sign-in is cleared by {COUNCIL_LABEL}, not from this screen, because switching off
                      somebody else{'\u2019'}s protection is exactly the thing an impostor would ask for.
                    </Text>
                    <Text style={styles.forgotText}>
                      Contact the council{'\u2019'}s customer service team, by phone or at the counter, and ask them to
                      reset two-factor sign-in on your resident app account. Take some identification with you, and tell
                      them the email address you sign in with{email.trim() ? ` (${email.trim()})` : ''}. They will put a
                      note on your record that it was done, and you will be told about it.
                    </Text>
                    {councilContactBlock}
                  </View>
                )}
                <View style={styles.registerRow}>
                  <Pressable accessibilityRole="button" onPress={cancelCode}
                    style={styles.pressTallMiddlePadded}>
                    <Text style={styles.link}>Back to sign in</Text>
                  </Pressable>
                </View>
              </>
            ) : (
              <>
            {/* ---- The error, and the two boxes it is about -----------------
                "Incorrect email or password" is deliberately about the PAIR:
                saying which of the two was wrong tells an attacker whether an
                address is registered. But a resident moving back up the form
                still has to be told that these two boxes are the ones in error,
                and until now neither carried anything at all — measured on the
                running app, aria-invalid and aria-describedby were both null on
                both boxes after a failed sign-in (WCAG 3.3.1 Error
                Identification, Level A).

                So the banner is given an id and both boxes point at it. The
                wording stays in one place, which is the only honest place for
                it, and each box now says "invalid" and says where the reason
                is. */}
            <Banner kind="error" nativeID={ERROR_ID}>{error}</Banner>
            <Field
              label="Email"
              required
              invalid={!!error}
              describedBy={error ? ERROR_ID : undefined}
              value={email}
              onChangeText={setEmail}
              autoCapitalize="none"
              keyboardType="email-address"
              autoComplete="email"
              placeholder="you@example.com"
            />
            <Field
              label="Password"
              required
              invalid={!!error}
              describedBy={error ? ERROR_ID : undefined}
              value={password}
              onChangeText={setPassword}
              secureTextEntry
              autoComplete="current-password"
              placeholder="Your password"
              onSubmitEditing={submit}
            />
            <Button title="Sign in" onPress={submit} busy={busy} />

            {/* Somebody who cannot remember their password needs an answer on
                this screen, and until now there was none at all — no link, no
                sentence, nothing. There is deliberately no reset form here
                either: this build has no resident password-reset endpoint, and
                a button that pretends to send an email nobody will receive is
                worse than silence. So the affordance is honest — it says who
                can actually do it and what to ask for. If a self-service reset
                is added later, this is the place it belongs. */}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Forgotten your password?"
              // ---- It is a disclosure, so it has to say which way it is ----
              // Pressing it reveals the panel below and nothing was announced:
              // aria-expanded was null before AND after, so a screen-reader
              // user pressed a button, heard nothing, and the explanation of how
              // to get their password back appeared silently underneath (WCAG
              // 4.1.2 Name, Role, Value, Level A). aria-controls names the thing
              // it opens, so a reader that offers "go to controlled element"
              // can take them straight there.
              aria-expanded={showForgot}
              aria-controls={showForgot ? FORGOT_PANEL_ID : undefined}
              onPress={() => setShowForgot((s) => !s)}
              // minHeight lives on forgotRow and is 44; hitSlop is gone, because
              // react-native-web's Pressable ignores it and leaving it there
              // reads as a tap target that has been thought about when it has not.
              style={styles.forgotRow}
            >
              <Text style={styles.link}>Forgotten your password?</Text>
            </Pressable>
            {showForgot && (
              <View nativeID={FORGOT_PANEL_ID} style={styles.forgotPanel}>
                <Text style={styles.forgotText}>
                  Passwords for this app are reset by {COUNCIL_LABEL}, not from this screen — it is how they make sure
                  it is really you before anyone gets back into your account.
                </Text>
                <Text style={styles.forgotText}>
                  Contact the council’s customer service team — by phone, or at the customer service counter — and ask
                  them to reset your resident app password. Have some identification with you, and tell them the email
                  address you sign in with{email.trim() ? ` (${email.trim()})` : ''}.
                </Text>
                <Text style={styles.forgotText}>
                  If you are already signed in on another device, you can change your password yourself under
                  My Account → Change Password.
                </Text>
                {councilContactBlock}
              </View>
            )}

            <View style={styles.registerRow}>
              <Text style={styles.textDim}>New here? </Text>
              <Pressable accessibilityRole="button" onPress={() => navigation.navigate('Register')}
                style={styles.pressTallMiddleTight}>
                <Text style={styles.link}>Create an account</Text>
              </Pressable>
            </View>
            <View style={styles.registerRow}>
              <Pressable accessibilityRole="button" onPress={() => navigation.navigate('Help')}
                style={styles.pressTallMiddleTight}>
                <Text style={styles.link}>Help and information</Text>
              </Pressable>
            </View>
              </>
            )}
          </View>
          {/* 22: read the app in your own language. */}
          <LanguageChoice />
          <Text style={styles.council}>Council: {COUNCIL_CODE}</Text>
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}

const useStyles = makeStyles(() => ({
  root: { flex: 1, backgroundColor: colors.brand },
  contactBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
    minHeight: 48, borderRadius: radius.pill, paddingHorizontal: 16, paddingVertical: 12,
    backgroundColor: colors.white, borderWidth: 1, borderColor: colors.brand, marginTop: spacing(2),
  },
  contactBtnText: { color: colors.brand, fontWeight: '700', fontSize: fs(14.5) },
  body: { paddingHorizontal: spacing(6), alignItems: 'stretch' },
  // A logo sits on the brand-coloured panel, so it gets a white plate behind it
  // — a council's logo is drawn for white paper and a dark one on a dark panel
  // disappears. The plate is the same shape as the badge it replaces.
  logoWrap: { alignSelf: 'center', backgroundColor: colors.white, borderRadius: 20, paddingHorizontal: 14, paddingVertical: 10 },
  brandMark: { width: 72, height: 72, borderRadius: 20, backgroundColor: colors.brandLight, alignSelf: 'center', alignItems: 'center', justifyContent: 'center' },
  brandTitle: { ...type.h1, color: colors.onBrand, textAlign: 'center', marginTop: spacing(4) },
  brandSub: { color: colors.onBrandSubtle, textAlign: 'center', marginTop: 6, marginBottom: spacing(8) },
  cardArea: { backgroundColor: colors.white, borderRadius: radius.lg, padding: spacing(5) },
  // 44, not 24. This is a disclosure control on the sign-in card and it was
  // relying on `hitSlop={8}` for the rest of its target, which react-native-web's
  // Pressable ignores entirely — so on the build residents actually run it was a
  // 24px-high strip, on the one screen every resident has to get past. 44 is the
  // minimum target everywhere else in this app (AppHeader's iconBtn, the
  // calendar's month arrows), and hitSlop has been dropped from the tag rather
  // than left there implying a protection it does not give on web.
  forgotRow: { alignItems: 'center', justifyContent: 'center', marginTop: spacing(4), minHeight: 44, paddingVertical: 4 },
  stepTitle: { ...type.h2, color: colors.text, marginBottom: 6 },
  stepText: { color: colors.textDim, fontSize: fs(13.5), lineHeight: 20, marginBottom: 12 },
  stepNote: { color: colors.textDim, fontSize: fs(12.5), lineHeight: 18, marginTop: 10, textAlign: 'center' },
  forgotPanel: { backgroundColor: colors.brandDim, borderRadius: radius.sm, padding: spacing(3), marginTop: spacing(3), gap: spacing(2) },
  forgotText: { color: colors.text, fontSize: fs(13), lineHeight: 19 },
  registerRow: { flexDirection: 'row', justifyContent: 'center', marginTop: spacing(4) },
  link: { color: colors.brand, fontWeight: '700' },
  council: { color: 'rgba(255,255,255,0.86)', textAlign: 'center', marginTop: spacing(6), fontSize: fs(12) },
  /* moved from inline styles (Styling R3) */
  pressed: { opacity: 0.85 },
  fill: { flex: 1 },
  pressTallMiddlePadded: { minHeight: 44, justifyContent: 'center', paddingVertical: 4 },
  textDim: { color: colors.textDim },
  pressTallMiddleTight: { minHeight: 24, justifyContent: 'center', paddingVertical: 4 },
}));
