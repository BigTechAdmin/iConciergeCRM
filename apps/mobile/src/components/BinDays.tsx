import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { colors, radius, spacing, makeStyles, fs } from '../theme';
import type { BinCollection } from '../api/types';

/* =============================================================================
 * WHICH BIN GOES OUT, AND WHEN.
 *
 * The question this app is opened for more than any other, so it is drawn the
 * same way everywhere it appears: on the property list, on the property, and at
 * the top of the calendar.
 *
 * ===================== THE COLOUR IS NEVER THE ANSWER ========================
 *
 * A bin calendar drawn as coloured squares is the commonest accessibility
 * failure in this whole category of app. Roughly one man in twelve cannot tell
 * the red lid from the green one, and a screen reader sees nothing at all in a
 * coloured box. So the swatch is decoration, marked as such, and the bin is
 * named in words next to it every time (WCAG 1.4.1). The colour NAME - "Red",
 * "Green" - is part of that wording, because it is also what a resident reads
 * off a printed calendar in black and white.
 * ===========================================================================*/

const DAY_MS = 86400000;
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/**
 * "Today", "Tomorrow", "Wednesday", or a date once it is far enough away that
 * the weekday alone would be ambiguous.
 *
 * Today and tomorrow are named rather than dated because that is the moment the
 * answer changes something: the bin has to go out tonight.
 */
export function whenWords(date: string): string {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const d = new Date(date + 'T00:00:00');
  if (isNaN(d.getTime())) return date;
  const days = Math.round((d.getTime() - today.getTime()) / DAY_MS);
  if (days === 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  if (days > 1 && days < 7) return d.toLocaleDateString('en-AU', { weekday: 'long' });
  return d.toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' });
}

/** Tonight, meaning the bin goes out this evening. */
export const isUrgent = (date: string) => {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const d = new Date(date + 'T00:00:00');
  const days = Math.round((d.getTime() - today.getTime()) / DAY_MS);
  return days === 0 || days === 1;
};

export const todayIso = () => iso(new Date());

/** The lid, as a mark beside the words rather than instead of them. */
export function Lid({ colour, size = 14 }: { colour: string; size?: number }) {
  const styles = useStyles();
  return (
    <View
      // Decoration: everything it conveys is written next to it. Announcing the
      // swatch as well would read the bin out twice.
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      aria-hidden
      style={[styles.roundedBordered, { width: size, height: size, backgroundColor: colour }]}
    />
  );
}

/**
 * The next collection for each bin.
 *
 * `compact` is the property-list version: one line per bin, no explanation.
 * The full version adds the reason a date has moved, which is the part that
 * stops the phone call on the Tuesday after Anzac Day.
 */
export function NextCollections({ items, compact = false }: { items?: BinCollection[] | null; compact?: boolean }) {
  const styles = useStyles();
  if (!items || items.length === 0) return null;
  return (
    <View style={compact ? undefined : styles.list}>
      {items.map((c) => (
        <View key={c.binTypeId} style={[styles.row, !compact && styles.rowPadded]}>
          <Lid colour={c.lidColour} />
          <View style={styles.fill}>
            <Text style={styles.binName} numberOfLines={1}>
              {compact ? c.shortName : c.name}
            </Text>
            {!compact && !!c.changeReason && (
              <Text style={styles.moved}>
                Moved{c.movedFrom ? ` from ${whenWords(c.movedFrom)}` : ''}: {c.changeReason}
              </Text>
            )}
          </View>
          <Text style={[styles.when, isUrgent(c.date) && styles.whenSoon]} numberOfLines={1}>
            {whenWords(c.date)}
          </Text>
        </View>
      ))}
    </View>
  );
}

/** What goes in a bin and what must not, in the council's own words. */
export function BinContents({ bin }: { bin: BinCollection }) {
  const styles = useStyles();
  if (!bin.goesIn && !bin.keepOut) return null;
  return (
    <View style={styles.contents}>
      {!!bin.goesIn && (
        <Text style={styles.goesIn}>
          <Text style={styles.contentsLabel}>Goes in: </Text>{bin.goesIn}
        </Text>
      )}
      {!!bin.keepOut && (
        <Text style={styles.keepOut}>
          <Text style={styles.contentsLabel}>Keep out: </Text>{bin.keepOut}
        </Text>
      )}
    </View>
  );
}

const useStyles = makeStyles(() => ({
  list: { gap: 2 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 7 },
  rowPadded: { paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: colors.line },
  binName: { color: colors.text, fontSize: fs(14), fontWeight: '600' },
  moved: { color: colors.warn, fontSize: fs(12), marginTop: 2, lineHeight: 17 },
  when: { color: colors.textDim, fontSize: fs(14), fontWeight: '700' },
  whenSoon: { color: colors.brand },
  contents: { marginTop: 6, gap: 4 },
  contentsLabel: { fontWeight: '700', color: colors.text },
  goesIn: { color: colors.textDim, fontSize: fs(12.5), lineHeight: 18 },
  keepOut: { color: colors.textDim, fontSize: fs(12.5), lineHeight: 18 },
  card: { backgroundColor: colors.card, borderRadius: radius.md, padding: spacing(4) },
  /* moved from inline styles (Styling R3) */
  roundedBordered: { borderRadius: 4, borderWidth: 1, borderColor: 'rgba(0,0,0,0.3)' },
  fill: { flex: 1 },
}));
