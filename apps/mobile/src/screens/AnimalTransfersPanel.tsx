import React, { useCallback, useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { colors, spacing, type, makeStyles } from '../theme';
import { Banner, Button, Card } from '../components/ui';
import { Select } from '../components/inputs';
import { portal } from '../api/portal';

/* =============================================================================
 * AN ANIMAL BEING TRANSFERRED TO YOU (build 21d), on the Animals list. The new
 * owner sees the animal and accepts or declines; they never see the current
 * owner's name or address.
 * ===========================================================================*/
export function AnimalTransfersPanel({ onChanged }: { onChanged?: () => void }) {
  const styles = useStyles();
  const [data, setData] = useState<any | null>(null);
  const [prop, setProp] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const load = useCallback(async () => { try { setData(await portal.myAnimalRequests()); } catch { setData(null); } }, []);
  useEffect(() => { load(); }, [load]);
  const act = async (fn: () => Promise<any>, msg: string) => { setError(null); try { await fn(); setDone(msg); load(); onChanged?.(); } catch (e: any) { setError(e?.message || 'That could not be done.'); } };
  const incoming = data?.incoming || [];
  if (!incoming.length && !done && !error) return null;
  return (
    <View>
      <Banner kind="success">{done}</Banner>
      <Banner kind="error">{error}</Banner>
      {incoming.map((t: any) => (
        <Card key={t.id} style={styles.block}>
          <Text style={styles.name}>{t.animalName || 'An animal'} is being transferred to you</Text>
          <Text style={styles.body}>{t.species}{t.breed ? `, ${t.breed}` : ''}. Accepting makes you its registered owner.</Text>
          {(data?.properties || []).length > 0 && <Select label="Where it will live" value={prop} options={data.properties.map((p: any) => ({ value: p.id, label: p.address }))} onChange={setProp} placeholder="Choose your property" />}
          <View style={styles.row}>
            <Button title="Decline" variant="ghost" onPress={() => act(() => portal.declineAnimalTransfer(t.id), 'Declined. The animal stays with its current owner.')} style={styles.fill} />
            <Button title="Accept" onPress={() => act(() => portal.acceptAnimalTransfer(t.id, prop), `${t.animalName || 'The animal'} is now registered to you.`)} style={styles.fill} />
          </View>
        </Card>
      ))}
    </View>
  );
}

const useStyles = makeStyles(() => ({
  block: { marginTop: spacing(3) },
  row: { flexDirection: 'row', gap: 10, marginTop: spacing(2) },
  fill: { flex: 1 },
  name: { ...type.body, fontWeight: '700', color: colors.text },
  body: { ...type.body, color: colors.text, marginTop: 4 },
}));
