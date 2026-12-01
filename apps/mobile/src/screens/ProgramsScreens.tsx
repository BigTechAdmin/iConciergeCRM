import React, { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { colors, spacing, type, makeStyles, fs } from '../theme';
import { Banner, Button, Card, Field, Lede, Loading, SectionTitle, PrivacyNote } from '../components/ui';
import { DateField } from '../components/Calendar';
import { FieldLabel } from '../components/inputs';
import { Screen } from '../components/Screen';
import { portal } from '../api/portal';
import type { AppScreenProps } from '../navigation/types';

/* =============================================================================
 * PROGRAMS: A PARENT REGISTERS THEIR CHILDREN (ML-08, BR-24)
 *
 * The programs the council runs (swimming lessons, holiday programs, classes),
 * the parent's own children or other participants, registering one for a
 * program, the waitlist and an offered place, and cancelling. Everything here
 * is the signed-in resident's own: the server scopes every participant and
 * every registration to their customer record, and another family's children
 * are never shown.
 * ========================================================================== */
const money = (n: any) => (Number(n) > 0 ? `$${Number(n).toFixed(2)}` : 'Free');
const day = (v?: string | null) => (v ? new Date(v).toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) : '');
const ages = (p: any) => (p.minAge != null && p.maxAge != null ? `Ages ${p.minAge} to ${p.maxAge}` : p.minAge != null ? `Ages ${p.minAge} and over` : p.maxAge != null ? `Ages up to ${p.maxAge}` : 'All ages');
const STATUS: Record<string, string> = {
  registered: 'Registered', waitlisted: 'On the waitlist', offered: 'A place is offered', lapsed: 'Offer lapsed',
  declined: 'Declined', cancelled: 'Cancelled',
};

export function ProgramsScreen({ navigation }: AppScreenProps<'Programs'>) {
  const styles = useStyles();
  const [programs, setPrograms] = useState<any[] | null>(null);
  const [people, setPeople] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [adding, setAdding] = useState<{ firstName: string; lastName: string; dateOfBirth: string | null } | null>(null);
  const [choosing, setChoosing] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      const [p, pa] = await Promise.all([portal.programs(), portal.programParticipants()]);
      setPrograms(p); setPeople(pa);
    } catch (e: any) { setError(e?.message || 'Could not load the programs.'); setPrograms([]); }
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  const saveChild = async () => {
    if (!adding) return;
    setBusy('add'); setError(null);
    try { await portal.saveProgramParticipant(adding); setAdding(null); setPeople(await portal.programParticipants()); }
    catch (e: any) { setError(e?.message || 'That could not be saved.'); }
    finally { setBusy(null); }
  };
  const register = async (programId: string, participantId: string, name: string) => {
    setBusy(`${programId}:${participantId}`); setError(null); setDone(null);
    try {
      const r = await portal.registerForProgram({ programId, participantId });
      setChoosing(null);
      setDone(r.status === 'waitlisted' ? `The program is full, so ${name} is on the waitlist (number ${r.position}). You will be told if a place comes up.` : `${name} is registered.${r.feeInvoiceId ? ' The fee is in My Payments.' : ''}`);
      await load();
    } catch (e: any) { setError(e?.message || 'That could not be done.'); }
    finally { setBusy(null); }
  };

  return (
    <Screen title="Programs">
      <Lede>Programs the council runs. Add your children (or yourself) once, then register them for a program. A full program puts them on the waitlist.</Lede>
      <Button title="My registrations" variant="ghost" onPress={() => navigation.navigate('MyPrograms')} />
      <Banner kind="error">{error}</Banner>
      <Banner kind="success">{done}</Banner>
      <SectionTitle>Who you register</SectionTitle>
      {people.map((p) => <Text key={p.id} style={styles.body}>{`${p.firstName} ${p.lastName}, born ${new Date(p.dateOfBirth + 'T00:00:00').toLocaleDateString('en-AU')}`}</Text>)}
      {!people.length && <Text style={styles.muted}>Nobody yet. Add a child to register them.</Text>}
      {!adding ? <Button title="Add a child or participant" variant="ghost" onPress={() => setAdding({ firstName: '', lastName: '', dateOfBirth: null })} /> : (
        <Card style={styles.card}>
          <Field label="First name" required value={adding.firstName} onChangeText={(v) => setAdding({ ...adding, firstName: v })} />
          <Field label="Last name" required value={adding.lastName} onChangeText={(v) => setAdding({ ...adding, lastName: v })} />
          {/* The box had no visible caption, so it was not clear whether it asked
              for the child's birthday or the program's date (13 November resident
              testing). It says so now, above the box, the way every other field does. */}
          <FieldLabel required>Date of birth (of the person you are registering)</FieldLabel>
          <DateField label="Date of birth of the person you are registering" value={adding.dateOfBirth} placeholder="DD/MM/YYYY" allowPast onChange={(v) => setAdding({ ...adding, dateOfBirth: v || null })} />
          <View style={styles.pair}>
            <Button title="Save" busy={busy === 'add'} onPress={saveChild} />
            <Button title="Cancel" variant="ghost" onPress={() => setAdding(null)} />
          </View>
          <PrivacyNote>Only you and council staff running the program see these details.</PrivacyNote>
        </Card>
      )}
      <SectionTitle>Programs open for registration</SectionTitle>
      {programs === null ? <Loading label="Loading the programs…" /> : programs.map((p) => (
        <Card key={p.id} style={styles.card}>
          <Text style={styles.title}>{p.name}</Text>
          <Text style={styles.muted}>{`${ages(p)}. ${money(p.fee)}. ${p.sessions} session${p.sessions === 1 ? '' : 's'}${p.firstSession ? `, starting ${day(p.firstSession)}` : ''}${p.venue ? ` at ${p.venue}` : ''}.`}</Text>
          {!!p.description && <Text style={styles.body}>{p.description}</Text>}
          <Text style={styles.muted}>{p.placesLeft > 0 ? `${p.placesLeft} place${p.placesLeft === 1 ? '' : 's'} left.` : `Full. ${p.waitlisted || 0} waiting.`}</Text>
          {choosing !== p.id ? (
            <Button title={p.placesLeft > 0 ? 'Register' : 'Join the waitlist'} variant="ghost" onPress={() => { setChoosing(p.id); if (!people.length) setAdding({ firstName: '', lastName: '', dateOfBirth: null }); }} />
          ) : (
            <View>
              <Text style={styles.small}>Who are you registering?</Text>
              {people.map((pa) => <Button key={pa.id} title={`${pa.firstName} ${pa.lastName}`} variant="ghost" busy={busy === `${p.id}:${pa.id}`} onPress={() => register(p.id, pa.id, pa.firstName)} />)}
              <Button title="Cancel" variant="ghost" onPress={() => setChoosing(null)} />
            </View>
          )}
        </Card>
      ))}
      {programs !== null && !programs.length && <Text style={styles.muted}>No programs are open for registration right now.</Text>}
    </Screen>
  );
}

export function MyProgramsScreen(_: AppScreenProps<'MyPrograms'>) {
  const styles = useStyles();
  const [rows, setRows] = useState<any[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(async () => {
    try { setRows(await portal.myProgramRegistrations()); } catch (e: any) { setError(e?.message || 'Could not load your registrations.'); setRows([]); }
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const act = async (id: string, what: 'accept' | 'decline' | 'cancel') => {
    setBusy(`${id}:${what}`); setError(null);
    try {
      if (what === 'accept') await portal.acceptProgramOffer(id);
      else if (what === 'decline') await portal.declineProgramOffer(id);
      else await portal.cancelProgramRegistration(id);
      await load();
    } catch (e: any) { setError(e?.message || 'That could not be done.'); }
    finally { setBusy(null); }
  };
  return (
    <Screen title="My Program Registrations">
      <Banner kind="error">{error}</Banner>
      {rows === null ? <Loading label="Loading your registrations…" /> : rows.map((r) => (
        <Card key={r.id} style={styles.card}>
          <Text style={styles.title}>{`${r.participant}: ${r.program}`}</Text>
          <Text style={styles.muted}>{`${STATUS[r.status] || r.status}${r.firstSession ? `. Starts ${day(r.firstSession)}` : ''}.`}</Text>
          {r.status === 'offered' && <Text style={styles.body}>{`A place has come up. Accept it by ${new Date(r.offerExpiresAt).toLocaleString('en-AU')}, or it goes to the next person waiting.`}</Text>}
          <View style={styles.pair}>
            {r.status === 'offered' && <Button title="Accept the place" busy={busy === `${r.id}:accept`} onPress={() => act(r.id, 'accept')} />}
            {r.status === 'offered' && <Button title="Decline" variant="ghost" busy={busy === `${r.id}:decline`} onPress={() => act(r.id, 'decline')} />}
            {['registered', 'waitlisted'].includes(r.status) && <Button title="Cancel this registration" variant="ghost" busy={busy === `${r.id}:cancel`} onPress={() => act(r.id, 'cancel')} />}
          </View>
        </Card>
      ))}
      {rows !== null && !rows.length && <Text style={styles.muted}>You have not registered anybody for a program yet.</Text>}
    </Screen>
  );
}

const useStyles = makeStyles(() => ({
  card: { marginTop: spacing(3) },
  title: { ...type.body, fontWeight: '700', color: colors.text, fontSize: fs(17) },
  body: { ...type.body, color: colors.text, marginTop: spacing(1) },
  muted: { ...type.small, color: colors.textDim, marginTop: spacing(1) },
  small: { ...type.small, color: colors.textDim, marginVertical: spacing(2) },
  pair: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing(2), marginTop: spacing(2) },
}));
