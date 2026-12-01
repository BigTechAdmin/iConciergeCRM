import React from 'react';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { StyleProp, ViewStyle } from 'react-native';
import { spacing, makeStyles } from '../theme';
import { Button } from './ui';
import type { AppStackParamList } from '../navigation/types';

/**
 * "Contact the council", one tap from the sentence that says to.
 *
 * Seventeen screens in this app end a dead end with some form of "please
 * contact the council". Every one of them was a full stop: the sentence told a
 * resident to do something the app gave them no way to do, on the screen where
 * the app had just refused them. This is the way to do it, and it goes directly
 * beneath the sentence rather than in the menu, because a resident who has just
 * been told they cannot lodge their request is not about to go looking.
 *
 * It is the shared `Button` and not a hand-rolled link: that component already
 * declares its role, names itself from its title and is 48 pixels tall, none of
 * which a `<Text onPress>` would be. Ghost, because on every screen it appears
 * on there is a primary action that is the better outcome — add your property,
 * try again, choose a different type — and contacting the council is the way
 * round when that is not possible.
 */
export function ContactCouncilButton({ title, style }: { title?: string; style?: StyleProp<ViewStyle> }) {
  const styles = useStyles();
  const nav = useNavigation<NativeStackNavigationProp<AppStackParamList>>();
  return (
    <Button
      title={title || 'Contact the council'}
      variant="ghost"
      onPress={() => nav.navigate('Contact')}
      style={[styles.top2, style]}
    />
  );
}

const useStyles = makeStyles(() => ({
  top2: { marginTop: spacing(2) },
}));
