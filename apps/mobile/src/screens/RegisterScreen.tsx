import React, { useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '../components/icons';
import { colors, radius, spacing, type, makeStyles, fs } from '../theme';
import { Banner, Button, Field, Lede } from '../components/ui';
import { PasswordStrength } from '../components/PasswordStrength';
import { useAuth } from '../auth/AuthContext';
import { RelationshipChoice, isRatesRelationship } from '../components/PropertyLinking';
import { FieldLabel } from '../components/inputs';
import { PhoneField, AddressTypeahead } from '../components/PhoneField';
import { EmailCodeStep } from '../components/EmailCodeStep';
import { portal } from '../api/portal';
import type { EmailVerification } from '../api/types';
import type { AuthScreenProps } from '../navigation/types';
import { CollectionNotice } from './HelpScreens';
import type { PasswordVerdict } from '../api/types';

export function RegisterScreen({ navigation }: AuthScreenProps<'Register'>) {
  const styles = useStyles();
  const { register } = useAuth();
  const insets = useSafeAreaInsets();
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [email, setEmail] = useState('');
  const [mobile, setMobile] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  /* YOUR PROPERTY, at sign-up and optional (0325). The answer to "do you own or
     rent" is asked here because it decides what the resident will see: a renter
     never sees the rates for the place they rent. The property is linked as soon
     as the account exists; the rates notice is confirmed afterwards on My
     Properties, where the resident is signed in and the council's address list
     can be offered as they type. */
  const [addressText, setAddressText] = useState('');
  const [relationship, setRelationship] = useState<string | null>(null);

  // No AppHeader on this screen, so it names itself — otherwise the tab and the
  // screen-reader announcement say "Register", the route identifier (WCAG 2.4.2).
  React.useEffect(() => {
    if (Platform.OS !== 'web') return;
    const doc = (globalThis as any)?.document;
    if (doc) doc.title = 'Create an account — Council services';
  }, []);
  const [error, setError] = useState<string | null>(null);
  /* The council requires the address confirmed before the account is used
     (crm-2026-11-05c): the account exists, and this is the code step. */
  const [verify, setVerify] = useState<EmailVerification | null>(null);
  const [verdict, setVerdict] = useState<PasswordVerdict | null>(null);
  /* Which box the message above is about, so the box itself can say it is the
   * one at fault. The wording stays in the banner — repeating it under every
   * field would say the same sentence three times — and the fields point at it
   * with aria-describedby (WCAG 3.3.1 Error Identification, Level A). */
  const [errorField, setErrorField] = useState<'password' | 'confirm' | null>(null);
  /* A per-instance id, not a constant: React Navigation keeps the screen you
   * came from mounted underneath this one, so a fixed id would be duplicated in
   * the document and aria-describedby would resolve to whichever came first. */
  const ERROR_ID = React.useId();

  const submit = async () => {
    setError(null);
    setErrorField(null);
    /*
     * The rule used to be `password.length < 6`, typed into this file — and the
     * staff app said 5, and the server said something else again. Now the check
     * in front of the resident is the server's own verdict on this exact
     * password, so the two cannot disagree, and the sentence they read is the
     * sentence the server would have given them. The server still decides: if
     * the meter never answered (offline, or the API is still starting) this is
     * simply skipped and Submit gets the real answer.
     */
    if (verdict && !verdict.ok) { setErrorField('password'); return setError(verdict.message || 'Choose a different password.'); }
    if (password !== confirm) { setErrorField('confirm'); return setError('The two passwords don’t match.'); }
    setBusy(true);
    try {
      if (addressText.trim() && !relationship) { setBusy(false); return setError('Tell us whether you own, rent or manage the property, or leave the address empty.'); }
      const needs = await register({
        email, password, firstName, lastName, mobile,
        property: addressText.trim() && relationship ? { addressText: addressText.trim(), relationship } : undefined,
      });
      if (needs) setVerify(needs);
    } catch (e: any) {
      setError(e?.message || 'Could not create your account.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.root}>
      <View role="banner" style={[styles.header, { paddingTop: insets.top + 8 }]}>
        {/* Measured on the running build: this button's accessible name was the
            single codepoint U+EB2A — the Ionicons chevron, out of a private-use
            font range. A screen reader announces "button" and a character it
            cannot pronounce; axe passes it, because the name is not empty. */}
        <Pressable accessibilityRole="button" accessibilityLabel="Go back to sign in" hitSlop={10} onPress={() => navigation.goBack()} style={styles.back}>
          <Ionicons name="chevron-back" size={26} color={colors.onBrand} />
        </Pressable>
        <Text accessibilityRole="header" aria-level={1} style={styles.headerTitle}>Create your account</Text>
        <View style={styles.back} />
      </View>
      <KeyboardAvoidingView style={styles.fill} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView role="main" contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + spacing(8) }]} keyboardShouldPersistTaps="handled">
          {/* This used to promise that an email address the council already held
              would link the new account to the existing record. Registration has
              not done that since it was found to be an account takeover (see
              PortalService.register), so the sentence was telling residents
              something untrue. */}
          {verify ? (
            <EmailCodeStep verify={verify}
              onMfa={() => navigation.goBack()}
              onBack={() => navigation.goBack()} />
          ) : <>
          <Lede>
            Create your account, and add the property you live in or own if you like.
          </Lede>
          <Banner kind="error" nativeID={ERROR_ID}>{error}</Banner>
          {/* No placeholder on the name boxes. These shipped as "Gloria" and
              "Jean" — the system owner's own name, shown to every resident of
              every council at sign-up. A name field needs no example anyway:
              nobody has ever been unsure what goes in it. */}
          <Field label="First name" value={firstName} onChangeText={setFirstName} />
          <Field label="Last name" value={lastName} onChangeText={setLastName} />
          <Field label="Email" required value={email} onChangeText={setEmail} autoCapitalize="none" keyboardType="email-address" placeholder="you@example.com" />
          <PhoneField label="Mobile" kind="mobile" value={mobile} onChange={setMobile} hint="In international form, so the council can text you. Type it the usual way, for example 0408 698 939." />
          <Field label="Password" required invalid={errorField === 'password'} describedBy={errorField === 'password' ? ERROR_ID : undefined} value={password} onChangeText={setPassword} secureTextEntry autoComplete="new-password" placeholder="A few unrelated words" />
          <PasswordStrength password={password} identifiers={[email, firstName, lastName]} onVerdict={setVerdict} />
          <Field label="Confirm password" required invalid={errorField === 'confirm'} describedBy={errorField === 'confirm' ? ERROR_ID : undefined} value={confirm} onChangeText={setConfirm} secureTextEntry autoComplete="new-password" placeholder="Re-enter your password" onSubmitEditing={submit} />
          <Text accessibilityRole="header" aria-level={2} style={styles.section}>Your property (optional)</Text>
          <AddressTypeahead label="Street address" value={addressText} onChange={setAddressText} search={portal.signupAddressSearch} placeholder="Start typing, e.g. 9 Poplar Avenue" />
          {!!addressText.trim() && <>
            <FieldLabel>How are you connected to it?</FieldLabel>
            <RelationshipChoice value={relationship} onChange={setRelationship} />
            {isRatesRelationship(relationship) && <Text style={styles.hint}>Once you’re signed in, confirm your rates notice on My Properties to see and pay the rates.</Text>}
          </>}
          <CollectionNotice context="registration" />
          <Button title="Create account" onPress={submit} busy={busy} />
          </>}
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}

const useStyles = makeStyles(() => ({
  root: { flex: 1, backgroundColor: colors.bg },
  header: { backgroundColor: colors.brand, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, paddingBottom: 14 },
  /* 44 BY 44. It was 40 by 32 with hitSlop making up the difference, and
     react-native-web ignores hitSlop, so on the resident's phone the only way
     back off the sign-up screen was a 40 by 32 target. */
  back: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  headerTitle: { flex: 1, textAlign: 'center', color: colors.onBrand, fontSize: fs(18), fontWeight: '700' },
  body: { padding: spacing(5), gap: 2 },
  section: { ...(type.h3 as any), color: colors.text, marginTop: spacing(4), marginBottom: spacing(2) },
  hint: { color: colors.textDim, fontSize: fs(13), lineHeight: 18, marginBottom: spacing(3) },
  /* moved from inline styles (Styling R3) */
  fill: { flex: 1 },
}));
