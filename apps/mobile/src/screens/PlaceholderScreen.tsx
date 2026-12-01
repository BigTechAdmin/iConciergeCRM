import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '../components/icons';
import { colors, spacing, type, makeStyles } from '../theme';
import { Screen } from '../components/Screen';
import type { AppScreenProps } from '../navigation/types';

/**
 * A friendly "coming soon" screen for menu items whose backend isn't built yet
 * (Councillor Requests, Permits, Venue/Waste Bookings, iWasteless, About, …).
 * Keeps the menu complete and navigable without dead ends.
 */
export function PlaceholderScreen({ route }: AppScreenProps<'Placeholder'>) {
  const styles = useStyles();
  const title = route.params?.title || 'Coming soon';
  return (
    <Screen title={title} scroll={false}>
      <View style={styles.wrap}>
        <View style={styles.circle}>
          <Ionicons name="construct-outline" size={40} color={colors.brand} />
        </View>
        <Text style={styles.h}>{title}</Text>
        <Text style={styles.p}>This part of your council app is on the way. It’ll appear here as soon as it’s ready.</Text>
      </View>
    </Screen>
  );
}

const useStyles = makeStyles(() => ({
  wrap: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing(8) },
  circle: { width: 88, height: 88, borderRadius: 44, backgroundColor: colors.brandDim, alignItems: 'center', justifyContent: 'center', marginBottom: spacing(4) },
  h: { ...type.h2, color: colors.text, textAlign: 'center' },
  p: { color: colors.textDim, textAlign: 'center', marginTop: spacing(2), lineHeight: 21 },
}));
