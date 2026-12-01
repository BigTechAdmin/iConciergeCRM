import React from 'react';
import { Text, View } from 'react-native';
import { colors, spacing, type, makeStyles, fs } from '../theme';
import { Button, Card } from '../components/ui';

/* =============================================================================
 * Small shared pieces for the build 24 resident screens: a date written the
 * Australian way, and one card for a request with its status, its details and
 * a withdraw button where one applies.
 * ===========================================================================*/
export const day = (v?: string | null) => (v ? new Date(`${String(v).slice(0, 10)}T00:00:00`).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' }) : '');

export function RequestCard({ title, status, lines, onWithdraw, withdrawLabel = 'Withdraw' }: { title: string; status: string; lines: Array<string | null | undefined | false>; onWithdraw?: () => void; withdrawLabel?: string }) {
  const styles = useStyles();
  return (
    <Card style={styles.block}>
      <View style={styles.rowBetween}><Text style={styles.name}>{title}</Text><Text style={styles.status}>{status}</Text></View>
      {lines.filter(Boolean).map((l, i) => <Text key={i} style={i === 0 ? styles.muted : styles.body}>{l as string}</Text>)}
      {onWithdraw && <Button title={withdrawLabel} variant="ghost" onPress={onWithdraw} />}
    </Card>
  );
}

export const useFormStyles = makeStyles(() => ({
  row: { flexDirection: 'row', gap: 10 },
  fill: { flex: 1 },
  block: { marginTop: spacing(3) },
  muted: { ...type.small, color: colors.textDim, marginTop: 4 },
  body: { ...type.body, color: colors.text, marginTop: 4 },
}));

const useStyles = makeStyles(() => ({
  block: { marginTop: spacing(3) },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  name: { ...type.body, fontWeight: '700', color: colors.text, flexShrink: 1 },
  muted: { ...type.small, color: colors.textDim, marginTop: 4 },
  body: { ...type.body, color: colors.text, marginTop: 4 },
  status: { color: colors.brand, fontWeight: '700', fontSize: fs(12.5) },
}));
