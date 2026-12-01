import React, { useState } from 'react';
import { Image, StyleSheet, Text, TextInput, View } from 'react-native';
import { colors, radius, spacing, makeStyles, fs } from '../theme';
import { Banner, Button, Card } from '../components/ui';
import { FieldLabel } from '../components/inputs';
import { Screen } from '../components/Screen';
import { PhotoChooser } from '../components/PhotoChooser';
import { portal } from '../api/portal';
import { PickedImage } from '../util/image';
import type { AppScreenProps } from '../navigation/types';

export function AddCommentScreen({ route, navigation }: AppScreenProps<'AddComment'>) {
  const styles = useStyles();
  const { id } = route.params;
  // A councillor request is the same record with a different type kind, so the
  // comment goes to the councillor endpoint — which checks the caller really is
  // an elected member before writing.
  const councillor = (route.params as any)?.councillor === true;
  const [body, setBody] = useState('');
  const [photo, setPhoto] = useState<PickedImage | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /**
   * The camera was refused and the library opened instead — see PhotoChooser.
   * It goes in this screen's own Banner, which is mounted before it has
   * anything to say and is therefore a live region a screen reader was already
   * watching (WCAG 4.1.3).
   */
  const [photoNote, setPhotoNote] = useState<string | null>(null);

  const submit = async () => {
    setError(null);
    if (!body.trim() && !photo) return setError('Enter a comment or attach a photo.');
    setBusy(true);
    try {
      const payload = {
        body: body.trim() || undefined,
        image: photo ? { dataBase64: photo.dataBase64, contentType: photo.contentType, filename: photo.filename, thumbBase64: photo.thumbBase64 } : null,
      };
      await (councillor ? portal.councillorRequestComment(id, payload) : portal.addComment(id, payload));
      navigation.goBack();
    } catch (e: any) {
      setError(e?.message || 'Could not add your comment.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen footerNote={<Banner kind="error">{error}</Banner>}
      title="Add Comment"
      footer={
        <View style={styles.rowGap}>
          <Button title="Cancel" variant="ghost" onPress={() => navigation.goBack()} style={styles.fill} />
          <Button title="Continue" onPress={submit} busy={busy} style={styles.flex1_3} />
        </View>
      }
    >

      <FieldLabel required>Comment</FieldLabel>
      <TextInput
        // The FieldLabel above renders a <Text>, so nothing ties it to this box
        // and it announced as "edit, blank" (WCAG 4.1.2 / 3.3.2).
        accessibilityLabel="Comment, required"
        value={body}
        onChangeText={setBody}
        placeholder="Add an update or reply…"
        placeholderTextColor={colors.textDim}
        multiline
        style={styles.textarea}
      />

      {/* THE CAMERA HERE TOO. This screen is where a resident says "it is
          still there" a fortnight later — they are standing in front of the
          thing again, and the one button offered opened their photo LIBRARY.
          Same pair of controls as the lodgement wizard, same reasoning, one
          component (components/PhotoChooser.tsx).

          The old photo error went through `Alert.alert`, which react-native-web
          does not implement — so on the build residents actually run, a refused
          or oversized photo said nothing at all to anybody. It goes in the
          Banner above with every other message on this screen. */}
      <View style={styles.spacer3} />
      <FieldLabel>Attachment</FieldLabel>
      <Text style={styles.hint}>A photo of how it looks now is the most useful thing you can add. It is optional.</Text>
      <View style={styles.spacer2} />
      {photo ? (
        <Card>
          <Image source={{ uri: photo.uri }} style={styles.preview} resizeMode="cover" />
          <View style={styles.top3}>
            <PhotoChooser compact onPicked={setPhoto} onError={setError} onNote={setPhotoNote} />
            <Button
              title="Remove photo"
              variant="ghost"
              onPress={() => { setPhoto(null); setPhotoNote(null); }}
              style={styles.top2}
            />
          </View>
        </Card>
      ) : (
        <PhotoChooser onPicked={setPhoto} onError={setError} onNote={setPhotoNote} />
      )}
      {/* Unconditional, like every Banner in this app. */}
      <View style={styles.spacer2} />
      <Banner kind="info">{photoNote}</Banner>
    </Screen>
  );
}

const useStyles = makeStyles(() => ({
  textarea: { borderWidth: 1.5, borderColor: colors.brandLight, backgroundColor: colors.white, borderRadius: radius.sm, paddingHorizontal: 14, paddingVertical: 12, fontSize: fs(16), color: colors.text, minHeight: 120, textAlignVertical: 'top' },
  hint: { color: colors.textDim, fontSize: fs(12.5), lineHeight: 18 },
  preview: { width: '100%', height: 180, borderRadius: radius.sm, backgroundColor: colors.brandDim },
  /* moved from inline styles (Styling R3) */
  rowGap: { flexDirection: 'row', gap: 10 },
  fill: { flex: 1 },
  flex1_3: { flex: 1.3 },
  spacer3: { height: spacing(3) },
  spacer2: { height: spacing(2) },
  top3: { marginTop: spacing(3) },
  top2: { marginTop: spacing(2) },
}));
