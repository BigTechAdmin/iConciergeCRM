import { Ionicons } from '../components/icons';
import { tint } from '../theme';

/**
 * Presentation helpers for notifications.
 *
 * A notification's icon and colour are not written by us: staff choose them when
 * they set a category up, and they arrive as free strings from the database. The
 * two functions here are the boundary where that untrusted-looking data becomes
 * something the app can render — one place, shared by the inbox and the settings
 * screen, so the two can never disagree about what an unknown value looks like.
 */

/** The tone names a council can pick from; anything else falls back. */
export type NotificationTone = keyof typeof tint;

/**
 * Resolve a category's tone to a tint pair. Teal is the fallback because it is
 * the closest to the brand: a category whose tone was mistyped, or added by a
 * newer council catalogue than this build knows about, should look ordinary
 * rather than shouting in red or vanishing into the background.
 */
export function notificationTint(tone?: string | null) {
  return tint[(tone || '') as NotificationTone] || tint.teal;
}

/**
 * Resolve a category's icon name to a real Ionicons glyph.
 *
 * Ionicons renders an unknown name as an empty box (and warns), which reads as a
 * broken app rather than as a missing icon, so the name is checked against the
 * glyph map before it is used.
 */
export function notificationIcon(
  icon?: string | null,
  fallback: keyof typeof Ionicons.glyphMap = 'notifications',
): keyof typeof Ionicons.glyphMap {
  const name = (icon || '').trim();
  return name && name in Ionicons.glyphMap ? (name as keyof typeof Ionicons.glyphMap) : fallback;
}
