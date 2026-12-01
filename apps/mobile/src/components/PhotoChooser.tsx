import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from './icons';
import { colors, radius, spacing, makeStyles, fs } from '../theme';
import { cameraAvailable, pickImage, pickImages, takePhoto, type PickedImage } from '../util/image';

/**
 * "Take a photo" first, "Choose from library" second.
 *
 * ---- WHY THIS IS A COMPONENT AND NOT THREE COPIES -------------------------
 *
 * Three screens attach a photograph to something a resident is reporting: the
 * service-request wizard, a comment added to a request already lodged, and a
 * waste booking. All three had exactly one button, "Select a photo…", and all
 * three opened the PHOTO LIBRARY — so a resident standing over the defect had
 * to find "Take Photo" inside somebody else's picker, having first left the app
 * to take the photograph. The camera is the button for every one of them, so
 * the pair of buttons is written once.
 *
 * ---- THE ORDER IS THE POINT -----------------------------------------------
 *
 * The camera is the PRIMARY action, drawn as the solid brand button, because it
 * is what a resident who is looking at the problem wants. The library is the
 * secondary one, and it stays, because half the reports are written up at the
 * kitchen table that evening from a photograph already taken.
 *
 * Where the camera cannot honestly be offered — a desktop browser, where the
 * file input's `capture` attribute is ignored — it is not drawn at all and the
 * library becomes the single primary button under a name that is true. See
 * `cameraAvailable()` in util/image.ts, which is where what the web build
 * actually does with `launchCameraAsync` is written down.
 *
 * ---- WHAT IT DOES NOT DO --------------------------------------------------
 *
 * It holds no message of its own. A failure, and the sentence explaining a
 * fallback to the library after a camera refusal, are handed to the caller so
 * they land in that screen's own Banner — which is already on the screen and
 * already a live region. A notice created at the same moment as its message is
 * a notice a blind resident never hears (WCAG 4.1.3), and this component cannot
 * know where a given screen keeps its banner.
 *
 * Nothing here shows a spinner while a picker is open, deliberately. The web
 * implementation resolves on the file input's `change` event, and a dialog the
 * resident dismisses fires no such event — so a "busy" state put up in front of
 * it would never come down.
 */
export function PhotoChooser({
  onPicked,
  onError,
  onNote,
  compact,
  multiple,
}: {
  /** A photo the resident chose, from either source. */
  onPicked: (image: PickedImage) => void;
  /** Something went wrong. Show it in the screen's error Banner. */
  onError: (message: string) => void;
  /** The camera was refused and the library opened instead — say why. */
  onNote?: (message: string) => void;
  /** Sit the two buttons side by side (used where a photo is already chosen). */
  compact?: boolean;
  /** Let the resident choose up to this many at once from the library. */
  multiple?: number;
}) {
  const styles = useStyles();
  const hasCamera = cameraAvailable();

  const fromCamera = async () => {
    try {
      const res = await takePhoto();
      if (res.fellBackBecause) onNote?.(res.fellBackBecause);
      if (res.image) onPicked(res.image);
    } catch (e: any) {
      onError(e?.message || 'Could not open the camera.');
    }
  };

  const fromLibrary = async () => {
    try {
      if (multiple && multiple > 1) {
        const { images, refused } = await pickImages(multiple);
        for (const img of images) onPicked(img);
        if (refused) onError(refused);
        return;
      }
      const img = await pickImage();
      if (img) onPicked(img);
    } catch (e: any) {
      onError(e?.message || 'Could not open your photos.');
    }
  };

  /* ONE BUTTON (crm-2026-11-05c). There were two, "Take a photo" and "Choose
     from library", and residents read them as two different routes to the same
     thing. The library picker already offers both on a phone: iOS and Android
     ask "Take Photo or Photo Library" the moment it opens, and a computer opens
     its file chooser. So it is the one button, and it says both. `fromCamera`
     stays above for a native build that wants a direct camera button again. */
  void hasCamera; void fromCamera;
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={multiple && multiple > 1 ? 'Take photos or choose from library' : 'Take a photo or choose from library'}
        onPress={fromLibrary}
        style={({ pressed }) => [styles.primary, pressed && styles.pressed]}
      >
        <Ionicons name="camera" size={20} color={colors.onBrand} />
        <Text style={styles.primaryText}>{compact ? (multiple && multiple > 1 ? 'Add more photos' : 'Add another photo') : (multiple && multiple > 1 ? 'Take photos or choose from library' : 'Take a photo or choose from library')}</Text>
      </Pressable>
    </View>
  );
}

/* Both buttons are sized with a real minHeight rather than padding plus a
   hitSlop: react-native-web's Pressable ignores hitSlop entirely, so a control
   that leans on it is the size of its glyph on the build residents actually run
   (WCAG 2.5.8). 48 is comfortably past the 44 this app holds itself to. */
const useStyles = makeStyles(() => ({
  row: { flexDirection: 'row', gap: 10 },
  half: { flex: 1 },
  primary: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9,
    minHeight: 48, borderRadius: radius.pill, paddingHorizontal: 18, paddingVertical: 12,
    backgroundColor: colors.brand,
  },
  primaryText: { color: colors.onBrand, fontWeight: '700', fontSize: fs(15) },
  secondary: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9,
    minHeight: 48, borderRadius: radius.pill, paddingHorizontal: 18, paddingVertical: 12,
    backgroundColor: colors.white, borderWidth: 1, borderColor: colors.brand,
  },
  secondaryText: { color: colors.brand, fontWeight: '700', fontSize: fs(15) },
  /* moved from inline styles (Styling R3) */
  pressed: { opacity: 0.85 },
}));
