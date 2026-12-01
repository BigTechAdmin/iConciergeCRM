import React, { useState } from 'react';
import { Banner, Button, Card, Field } from '../components/ui';
import { Screen } from '../components/Screen';
import { PasswordStrength } from '../components/PasswordStrength';
import { portal } from '../api/portal';
import type { AppScreenProps } from '../navigation/types';
import type { PasswordVerdict } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { makeStyles } from '../theme';

export function ChangePasswordScreen({ navigation }: AppScreenProps<'ChangePassword'>) {
  const styles = useStyles();
  const [oldPassword, setOld] = useState('');
  const [newPassword, setNew] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [verdict, setVerdict] = useState<PasswordVerdict | null>(null);
  // The resident's own email and name, so a password built out of them is caught
  // while they type rather than at Submit.
  const { account } = useAuth();

  const submit = async () => {
    setError(null);
    if (!oldPassword) return setError('Enter your current password.');
    // One rule, applied by the server, shown here. See PasswordStrength for why
    // this is not a `length < 6` typed into this file any more.
    if (verdict && !verdict.ok) return setError(verdict.message || 'Choose a different password.');
    if (newPassword === oldPassword) return setError('Your new password needs to be different from your current one.');
    if (newPassword !== confirm) return setError('The two new passwords don’t match.');
    setBusy(true);
    try {
      await portal.changePassword({ oldPassword, newPassword });
      // Said out loud, then out of the way. Going straight back left the resident
      // on the previous screen with no sign of whether the change had gone through
      // — on a password, that is the one thing they need to be sure of.
      setOld(''); setNew(''); setConfirm('');
      setDone(true);
    } catch (e: any) {
      setError(e?.message || 'Could not change your password.');
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <Screen title="Change Password" footer={<Button title="Done" onPress={() => navigation.goBack()} />}>
        <Banner kind="success">
          Your password has been changed. You’ll need the new one the next time you sign in.
        </Banner>
      </Screen>
    );
  }

  return (
    <Screen title="Change Password">
      <Banner kind="error">{error}</Banner>
      <Card>
        <Field label="Current password" required value={oldPassword} onChangeText={setOld} secureTextEntry autoComplete="current-password" />
        <Field label="New password" required value={newPassword} onChangeText={setNew} secureTextEntry autoComplete="new-password" placeholder="A few unrelated words" />
        <PasswordStrength password={newPassword} identifiers={[account?.email, account?.firstName, account?.lastName]} onVerdict={setVerdict} />
        <Field label="Confirm new password" required value={confirm} onChangeText={setConfirm} secureTextEntry autoComplete="new-password" onSubmitEditing={submit} />
      </Card>
      <Button title="Update password" onPress={submit} busy={busy} style={styles.topPx16} />
    </Screen>
  );
}

const useStyles = makeStyles(() => ({
  topPx16: { marginTop: 16 },
}));
