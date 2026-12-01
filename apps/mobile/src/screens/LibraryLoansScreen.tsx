import React, { useCallback, useState } from 'react';
import { Text } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { colors, spacing, type, makeStyles, fs } from '../theme';
import { Banner, Button, Card, EmptyState, Field, Lede, Loading, SectionTitle } from '../components/ui';
import { Screen } from '../components/Screen';
import { Ionicons } from '../components/icons';
import { portal } from '../api/portal';
import type { AppScreenProps } from '../navigation/types';

/* =============================================================================
 * LIBRARY LOANS (build 43).
 *
 * Laptops, kits and other equipment the library lends. Ask for one: if one is
 * free it is held for you to collect, otherwise you join the waitlist and are
 * told when it comes up. Items lent to members only ask for the member number,
 * which the council checks with the library system and keeps only the last
 * four characters of.
 * ===========================================================================*/
const day = (v?: string | null) => (v ? new Date(`${String(v).slice(0, 10)}T00:00:00`).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' }) : '');

export function LibraryLoansScreen(_props: AppScreenProps<'LibraryLoans'>) {
  const styles = useStyles();
  const [home, setHome] = useState<any | null>(null);
  const [member, setMember] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(async () => { try { setError(null); setHome(await portal.libraryHome()); } catch (e: any) { setHome({ items: [], loans: [] }); setError(e?.message || 'Could not load the library.'); } }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const ask = async (item: any) => {
    setBusy(item.id); setError(null); setDone(null);
    try {
      const r = await portal.libraryRequest({ itemId: item.id, memberNumber: member.trim() || undefined });
      setDone(r.status === 'reserved' ? `${item.name} is held for you to collect until ${day(r.reservedUntil)} (${r.reference}).` : `You are number ${r.position || 1} on the waitlist for ${item.name} (${r.reference}). You will be told when it comes up.`);
      load();
    } catch (e: any) { setError(e?.message || 'It could not be asked for.'); } finally { setBusy(null); }
  };
  const cancel = async (l: any) => { setError(null); try { await portal.libraryCancel(l.id); setDone(`${l.reference} cancelled.`); load(); } catch (e: any) { setError(e?.message || 'It could not be cancelled.'); } };
  return (
    <Screen title="Library loans" refreshing={false} onRefresh={load}>
      <Lede>Borrow a laptop, a kit or other equipment from the library.</Lede>
      <Banner kind="success">{done}</Banner>
      <Banner kind="error">{error}</Banner>
      {home === null ? <Loading label="Loading…" /> : <>
        {home.memberChecks && <Field label="Library member number" value={member} onChangeText={setMember} autoCapitalize="none" placeholder="For items lent to members" />}
        <SectionTitle>Your loans</SectionTitle>
        {!(home.loans || []).length && <Text style={styles.muted}>Nothing on loan or waiting.</Text>}
        {(home.loans || []).map((l: any) => (
          <Card key={l.id} style={styles.block}><Text style={styles.name}>{l.item}</Text>
            <Text style={styles.body}>{l.reference}. {l.statusLabel}{l.position ? `, number ${l.position}` : ''}{l.reservedUntil && l.status === 'reserved' ? `, collect by ${day(l.reservedUntil)}` : ''}{l.dueOn && l.status === 'out' ? `, due back ${day(l.dueOn)}` : ''}</Text>
            {['waitlisted', 'reserved'].includes(l.status) && <Button title="Cancel" variant="ghost" onPress={() => cancel(l)} />}</Card>
        ))}
        <SectionTitle>To borrow</SectionTitle>
        {!(home.items || []).length ? <EmptyState icon={<Ionicons name="laptop-outline" size={40} color={colors.brandLight} />} title="Nothing to borrow yet" body="When the library lends equipment through the app, it appears here." />
          : (home.items || []).map((i: any) => (
            <Card key={i.id} style={styles.block}><Text style={styles.name}>{i.name}</Text>
              <Text style={styles.muted}>{i.branch ? `${i.branch}. ` : ''}{i.loanDays} day loan{i.membersOnly ? ', members only' : ''}. {i.available ? 'Available now' : `${i.waiting} waiting`}</Text>
              {!!i.description && <Text style={styles.body}>{i.description}</Text>}
              <Button title={i.available ? 'Ask for it' : 'Join the waitlist'} variant="ghost" busy={busy === i.id} onPress={() => ask(i)} /></Card>))}
      </>}
    </Screen>
  );
}

const useStyles = makeStyles(() => ({
  block: { marginBottom: spacing(3) },
  name: { ...type.label, color: colors.text, fontSize: fs(16) },
  body: { color: colors.text, fontSize: fs(14), marginTop: spacing(1) },
  muted: { color: colors.textDim, fontSize: fs(13), marginTop: spacing(1) },
}));
