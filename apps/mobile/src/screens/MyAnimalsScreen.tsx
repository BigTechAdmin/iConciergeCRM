import React, { useCallback, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { Ionicons } from '../components/icons';
import { colors, radius, spacing, type, makeStyles, fs } from '../theme';
import { Screen } from '../components/Screen';
import { Banner, Button, Card, EmptyState, Lede, Loading, StatusPill } from '../components/ui';
import { MyApplications } from './ResidentApplyScreen';
import { portal } from '../api/portal';
import { AnimalTransfersPanel } from './AnimalTransfersPanel';
import { money, shortDate } from '../util/format';
import type { ResidentAnimal } from '../api/types';
import type { AppScreenProps } from '../navigation/types';

/**
 * The animals registered to this person.
 *
 * ---- WHAT THIS SCREEN IS FOR ----------------------------------------------
 * One question, asked of councils a hundred times a year: is my dog registered?
 * A council answering it on the telephone is a council paying somebody to read
 * a screen aloud. So each animal says, in this order, what it is, whether it is
 * identified, whether it is registered for life, when any annual permit expires,
 * and what is owed.
 *
 * ---- IDENTIFIED AND REGISTERED ARE SHOWN SEPARATELY -----------------------
 * They are different obligations with different deadlines: a microchip by twelve
 * weeks, a registration by six months. An owner who is told only "registered:
 * no" cannot tell which of the two they have to do.
 *
 * ---- WHAT IS DELIBERATELY NOT HERE ---------------------------------------
 * A DOG ATTACK REPORT. It names an injured person and very often a child, with
 * their injuries and what treatment they had, and none of that is the dog
 * owner's to read even about their own dog. No portal route touches it.
 *
 * THE POUND. An animal in a pound is a conversation to have with a person: the
 * owner needs to know where it is, what it will cost and by when. A row saying
 * "held until the 14th" with none of that is worse than a telephone call, so
 * what the detail screen carries instead is the pound's name and number.
 */

function tone(a: ResidentAnimal): { label: string; color: string } {
  if (a.status === 'deceased') return { label: 'Deceased', color: colors.textDim };
  if (a.status === 'rehomed') return { label: 'Rehomed', color: colors.textDim };
  if (Number(a.outstanding) > 0) return { label: 'To pay', color: colors.warn };
  if (a.declaredAs) return { label: 'Declared', color: colors.danger };
  if (!a.isRegistered) return { label: 'Not registered', color: colors.danger };
  const permitOver = !!a.permitExpiresOn && a.permitExpiresOn < new Date().toISOString().slice(0, 10);
  if (permitOver) return { label: 'Permit expired', color: colors.danger };
  return { label: 'Registered', color: colors.success };
}

export function MyAnimalsScreen({ navigation }: AppScreenProps<'MyAnimals'>) {
  const styles = useStyles();
  const [rows, setRows] = useState<ResidentAnimal[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try { setError(null); setRows(await portal.myAnimals()); }
    catch (e: any) { setRows([]); setError(e?.message || 'Could not load your animals.'); }
  }, []);
  /* On focus rather than once: a registration taken at the counter, a permit
     renewed, or a declaration made all change this list while the app is open,
     and a list that is right only on the first load is a list that tells
     somebody their dog is unregistered after they have just registered it. */
  useFocusEffect(useCallback(() => { load(); }, [load]));

  if (!rows) return <Screen title="Animals" scroll={false}><Loading label="Loading…" /></Screen>;

  const owing = rows.reduce((t, r) => t + Math.max(0, Number(r.outstanding) || 0), 0);
  const unregistered = rows.filter((r) => r.status === 'active' && !r.isRegistered).length;

  return (
    <Screen title="Animals" refreshing={refreshing}
      onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }}>
      <Banner kind="error">{error}</Banner>
      {/* Applying from the app (16 November): the resident can start one here, and sees its progress below. */}
      <Button title="Register an animal" onPress={() => navigation.navigate('ResidentApply', { kind: 'animal' })} />
      <MyApplications kinds={['animal']} />
      {/* 21d: an animal another owner is transferring to this resident. */}
      <AnimalTransfersPanel onChanged={load} />

      {rows.length === 0 && !error && (
        <EmptyState icon={<Ionicons name="paw-outline" size={34} color={colors.textDim} />}
          title="You have no animals registered with the council"
          body="A cat or a dog is microchipped by twelve weeks of age and registered with the council by six months. Register it here with the button above, and it will appear here once the council has added it." />
      )}

      {rows.length > 0 && (
        <>
          <Lede>
            {owing > 0
              ? `You have ${money(owing)} outstanding. Open an animal to see what it is for and to pay it.`
              : unregistered > 0
                ? `${unregistered === 1 ? 'One of your animals is' : `${unregistered} of your animals are`} not registered with the council. Registration is for life and is taken once.`
                : 'Everything is registered and nothing is outstanding.'}
          </Lede>
          {rows.map((a) => {
            const t = tone(a);
            return (
              <Pressable key={a.id} onPress={() => navigation.navigate('MyAnimal', { id: a.id })}
                accessibilityRole="button"
                accessibilityLabel={`${a.name || a.animalNumber}, ${a.species}, ${t.label}${Number(a.outstanding) > 0 ? `, ${money(a.outstanding)} to pay` : ''}`}>
                <Card>
                  <View style={styles.head}>
                    <Text style={styles.name}>{a.name || a.animalNumber}</Text>
                    <StatusPill label={t.label} color={t.color} />
                  </View>
                  <Text style={styles.meta}>
                    {a.species === 'cat' ? 'Cat' : a.species === 'dog' ? 'Dog' : 'Animal'}
                    {a.breed ? ` · ${a.breed}` : ''}
                    {a.colour ? ` · ${a.colour}` : ''}
                    {a.isDesexed ? ' · desexed' : ' · not desexed'}
                  </Text>
                  <View style={styles.rule} />
                  {/* THE TWO OBLIGATIONS, SEPARATELY. See the note at the top. */}
                  <Row label="Microchipped"
                    value={a.microchipNumber || 'No'}
                    bad={!a.microchipNumber} />
                  <Row label="Registered for life"
                    value={a.isRegistered ? (a.registeredOn ? shortDate(a.registeredOn) : 'Yes') : 'No'}
                    bad={!a.isRegistered && a.status === 'active'} />
                  {!!a.permitExpiresOn && (
                    <Row label="Annual permit"
                      value={`${a.permitExpiresOn < new Date().toISOString().slice(0, 10) ? 'expired ' : 'to '}${shortDate(a.permitExpiresOn)}`}
                      bad={a.permitExpiresOn < new Date().toISOString().slice(0, 10)} />
                  )}
                  {Number(a.outstanding) > 0 && (
                    <Row label="To pay" value={money(a.outstanding)} bad />
                  )}
                </Card>
              </Pressable>
            );
          })}
        </>
      )}
    </Screen>
  );
}

function Row({ label, value, bad }: { label: string; value: string; bad?: boolean }) {
  const styles = useStyles();
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={[styles.rowValue, bad && styles.dangerBold]}>{value}</Text>
    </View>
  );
}

const useStyles = makeStyles(() => ({
  head: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: spacing(2) },
  name: { ...(type.h3 as any), color: colors.text, flexShrink: 1 },
  meta: { color: colors.textDim, fontSize: fs(12.5), lineHeight: 18, marginTop: 2 },
  rule: { height: 1, backgroundColor: colors.line, marginVertical: spacing(2), borderRadius: radius.sm },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', paddingVertical: 3 },
  rowLabel: { color: colors.textDim, fontSize: fs(13), flex: 1, paddingRight: spacing(3) },
  rowValue: { color: colors.text, fontSize: fs(13.5), textAlign: 'right', flexShrink: 1 },
  /* moved from inline styles (Styling R3) */
  dangerBold: { color: colors.danger, fontWeight: '700' },
}));
