import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Ionicons } from './icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, type, makeStyles } from '../theme';
import { connectivity, subscribeConnectivity, type Connectivity } from '../util/connectivity';

/**
 * A one-line status strip, shown only when something is actually wrong with the
 * connection.
 *
 * WHY A BAR AND NOT AN ERROR SCREEN
 * ---------------------------------
 * Before this, losing signal produced a screenful of failures: every list said
 * "Can't reach the council server", every tap produced the same alert, and none
 * of them explained the one thing the resident could act on. A persistent strip
 * says it once, quietly, and gets out of the way — the app underneath stays
 * usable, drafts still save to the device, and nothing is blocked.
 *
 * WHY AT THE BOTTOM
 * -----------------
 * Above the header it would push the brand bar down and fight AppHeader's own
 * safe-area padding, which is the sort of thing that looks like a rendering bug.
 * At the bottom it reads as a status line, which is what it is, and it sits
 * above the home indicator via the safe-area inset.
 *
 * WHY TWO MESSAGES
 * ----------------
 * "You're offline" and "we can't reach your council's server" are different
 * problems with different fixes, and saying the wrong one is worse than saying
 * nothing. See util/connectivity.ts for how they are told apart.
 */
export function OfflineBar() {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const [state, setState] = useState<Connectivity>(() => connectivity());

  useEffect(() => subscribeConnectivity(() => setState(connectivity())), []);

  if (!state.offline && !state.serverUnreachable) return null;

  const offline = state.offline;
  return (
    <View
      style={[styles.bar, { paddingBottom: insets.bottom + 8 }, offline ? styles.offline : styles.unreachable]}
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
    >
      <Ionicons name={offline ? 'cloud-offline-outline' : 'alert-circle-outline'} size={15} color={offline ? colors.text : colors.warn} />
      <Text style={[styles.text, { color: offline ? colors.text : colors.warn }]} numberOfLines={2}>
        {offline
          ? "You're offline. You can keep looking around — new information will load when you reconnect."
          : "Can't reach your council's server right now. It may still be starting up."}
      </Text>
    </View>
  );
}

const useStyles = makeStyles(() => ({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingTop: 8,
    borderTopWidth: 1,
  },
  // Deliberately not red. Being out of signal is not an error the resident made
  // and not a failure of the app; a red alarm bar for a normal fact of phone
  // life is the sort of thing that makes people close an app.
  offline: { backgroundColor: colors.line, borderTopColor: colors.line },
  unreachable: { backgroundColor: colors.warnBg, borderTopColor: colors.warnBg },
  text: { ...type.small, flex: 1, lineHeight: 16 },
}));
