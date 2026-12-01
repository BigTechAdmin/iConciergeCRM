import React, { useMemo } from 'react';
import { noTranslate } from '../i18n/noTranslate';
import { Image, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from './icons';
import { colors, makeStyles, fs } from '../theme';
import { COUNCIL_NAME, LOGO_URL } from '../config';

/* =============================================================================
 * The mark at the top of the resident home screen.
 *
 * ---- WHAT WAS WRONG ---------------------------------------------------------
 * This drew a wordmark reading "DIGITAL CITY / COUNCIL" from Ionicons glyphs.
 * Digital City Council is the DEMO tenant. Every council that installs this
 * product was therefore shipping another council's name to its own residents,
 * on the first screen they see after signing in, with no way to change it short
 * of a rebuild they cannot do.
 *
 * ---- WHAT IT DOES NOW, IN ORDER ---------------------------------------------
 *   1. The council's LOGO, when brand.json names one and the file is really
 *      there. serve.cjs already serves /pwa/<name> from the pwa folder with an
 *      allowlist and a strict filename check — so a council dropping logo.png
 *      into the unzipped folder was already being served; it was simply never
 *      referenced by anything. Now it is.
 *   2. The council's NAME, drawn in the badge, when they have configured a name
 *      but no logo. Two lines, split on the last word, so "Riverina Shire
 *      Council" reads as a wordmark rather than as one long line.
 *   3. The plain badge with no wordmark at all, when nothing is configured.
 *      Not a name we invented, and above all not the demo council's — an
 *      unlabelled mark is honest; somebody else's name is not.
 *
 * The logo is deliberately NOT used as the app icon (see serve.cjs). A council
 * logo is usually a wide wordmark on a transparent ground; an app icon has to be
 * square and survive being cropped to a circle. Rendering one as the other is
 * how an install ends up with a letterboxed sliver on the home screen.
 * ===========================================================================*/

/**
 * Split a council name into a two-line wordmark.
 *
 * The last word is nearly always the generic half ("Council", "Shire"), so it
 * makes the natural second line — and the first line is what identifies them.
 * A single word stays a single line rather than being broken up.
 */
export function wordmarkLines(name: string): [string, string | null] {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length <= 1) return [parts[0] || '', null];
  return [parts.slice(0, -1).join(' '), parts[parts.length - 1]];
}

export function DccLogo({ size = 64, color = colors.brand, showWordmark = true }: { size?: number; color?: string; showWordmark?: boolean }) {
  const styles = useStyles();
  // Sized from the size prop, so it is a sheet made per size rather than an inline object.
  const sized = useMemo(() => StyleSheet.create({ wifi: { marginBottom: -size * 0.06 } }), [size]);
  // A logo replaces the whole mark, badge included: a council that has given us
  // their own logo has already decided what their identity looks like, and
  // putting it inside our ring would be us overruling them.
  if (LOGO_URL) {
    return (
      <Image
        source={{ uri: LOGO_URL }}
        style={[styles.image, { width: size * 2.6, height: size }]}
        resizeMode="contain"
        accessible
        accessibilityRole="image"
        accessibilityLabel={COUNCIL_NAME ? `${COUNCIL_NAME} logo` : 'Council logo'}
      />
    );
  }

  const [line1, line2] = wordmarkLines(COUNCIL_NAME);
  return (
    <View style={styles.centred}>
      <View style={[styles.ring, { width: size, height: size, borderRadius: size / 2, borderColor: color }]}>
        <Ionicons name="wifi" size={size * 0.34} color={color} style={sized.wifi} />
        <Ionicons name="business" size={size * 0.42} color={color} />
      </View>
      {showWordmark && !!line1 && (
        <View style={styles.centredTop} {...noTranslate()}>
          <Text style={[styles.line1, { color }]}>{line1.toUpperCase()}</Text>
          {!!line2 && <Text style={[styles.line2, { color }]}>{line2.toUpperCase()}</Text>}
        </View>
      )}
    </View>
  );
}

const useStyles = makeStyles(() => ({
  ring: { borderWidth: 2.5, alignItems: 'center', justifyContent: 'center' },
  line1: { fontSize: fs(13), fontWeight: '800', letterSpacing: 1, textAlign: 'center' },
  line2: { fontSize: fs(11), fontWeight: '700', letterSpacing: 3, textAlign: 'center' },
  /* moved from inline styles (Styling R3) */
  image: { maxWidth: '100%' },
  centred: { alignItems: 'center' },
  centredTop: { alignItems: 'center', marginTop: 6 },
}));
