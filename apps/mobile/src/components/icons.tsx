import React from 'react';
import { Ionicons as RawIonicons } from '@expo/vector-icons';

/* =============================================================================
 * The app's icon, and the one place that decides what assistive technology
 * hears when it meets one.
 * =============================================================================
 *
 * WHAT WENT WRONG. An icon font draws its pictures with codepoints from the
 * Unicode PRIVATE USE AREA (U+E000 to U+F8FF) — characters that exist only
 * inside that one font and have no meaning, no name and no pronunciation
 * anywhere else. `@expo/vector-icons` renders one as ordinary text, so on the
 * web build every icon puts a real character into the DOM.
 *
 * A browser computes a control's accessible name from its text content, so the
 * glyph was joining the name of whatever contained it. Measured on the running
 * app: 263 accessible names across the fifteen drawer destinations carried a
 * private-use codepoint, fifteen of them on interactive controls. A property
 * card announced as U+EB3C followed by "158 Beardy St, Armidale"; a venue
 * booking as U+EE30 followed by "Booking VH0005". A screen reader says nothing
 * at all for those characters, or says "private use character", or spells out
 * the hex. Voice control cannot match a name it cannot pronounce, so "click
 * Booking VH0005" stops working (WCAG 1.1.1 Non-text Content and 4.1.2 Name,
 * Role, Value, both Level A; 2.5.3 Label in Name for the voice-control half).
 *
 * WHY THIS IS A COMPONENT AND NOT 263 EDITS. Every icon in this app is either
 * decorative — it sits beside text that already says the same thing — or it IS
 * the control, in which case the control carries its own `accessibilityLabel`
 * and the glyph still must not be read. Both cases want the icon out of the
 * accessibility tree, so the rule belongs in one place rather than at every call
 * site, where the next icon added would miss it.
 *
 * So: the icon is hidden from assistive technology BY DEFAULT, and the rare icon
 * that is genuinely the only content of a control takes an `accessibilityLabel`
 * of its own and is exposed as an image with that name instead.
 *
 * `aria-hidden` is what the web build actually reads — react-native-web 0.19
 * maps aria-* and ignores `accessibilityState` — and the two React Native props
 * beside it are the same instruction for the native builds.
 * ========================================================================== */

type RawProps = React.ComponentProps<typeof RawIonicons>;
export type IconName = keyof typeof RawIonicons.glyphMap;

function IoniconsAccessible(props: RawProps) {
  // A name means the caller is using the icon AS the content, so it stays in the
  // tree and is announced as an image with that name. Anything else is
  // decoration and is taken out of the tree entirely.
  const named = !!(props.accessibilityLabel || (props as any)['aria-label']);
  const hidden = {
    'aria-hidden': true,
    accessibilityElementsHidden: true,
    importantForAccessibility: 'no-hide-descendants' as const,
  };
  return <RawIonicons {...props} {...(named ? { role: 'img' as const } : hidden)} />;
}

/* `glyphMap` is carried across because the icon NAME is a type throughout this
 * app (`keyof typeof Ionicons.glyphMap`), and a menu entry or an amenity whose
 * icon does not exist renders as an empty box. Keeping the map here means the
 * type keeps working with no import of the raw set anywhere else. */
IoniconsAccessible.glyphMap = RawIonicons.glyphMap;

export const Ionicons = IoniconsAccessible;
