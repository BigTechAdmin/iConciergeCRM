import React, { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { colors, spacing, type, makeStyles, fs } from '../theme';
import { Banner, Button, Card, EmptyState, Field, Lede, Loading, SectionTitle } from '../components/ui';
import { Screen } from '../components/Screen';
import { Select, CheckRow, FieldLabel } from '../components/inputs';
import { Ionicons } from '../components/icons';
import { portal } from '../api/portal';
import { pickDocument } from '../util/image';
import type { AppScreenProps } from '../navigation/types';

/* =============================================================================
 * SPORTSGROUND SEASONS (build 43).
 *
 * A club applies for its grounds for the season: its teams, age groups,
 * training or matches, the days and start times it would like, the grounds it
 * prefers, and its insurance and child safety documents. The draft saves as it
 * goes. Once the council allocates, the seasonal bookings and the invoice
 * appear under Venue Bookings. A club sees only its own application.
 * ===========================================================================*/
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const day = (v?: string | null) => (v ? new Date(`${String(v).slice(0, 10)}T00:00:00`).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
type Team = { name: string; ageGroup: string; need: 'training' | 'match'; sessions: string; durationMinutes: string; preferredDays: number[]; preferredVenueIds: string[]; preferredStart: string; needsLights: boolean };
const blankTeam = (): Team => ({ name: '', ageGroup: '', need: 'training', sessions: '1', durationMinutes: '90', preferredDays: [], preferredVenueIds: [], preferredStart: '', needsLights: false });

export function SportsgroundSeasonsScreen(_props: AppScreenProps<'SportsgroundSeasons'>) {
  const styles = useStyles();
  const [home, setHome] = useState<any | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [starting, setStarting] = useState<any | null>(null);
  const [club, setClub] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => { try { setError(null); setHome(await portal.sgHome()); } catch (e: any) { setHome({ seasons: [], grounds: [], applications: [] }); setError(e?.message || 'Could not load the seasons.'); } }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  if (open) return <ApplicationView id={open} home={home} onBack={(m) => { setOpen(null); setDone(m || null); load(); }} />;
  if (starting) {
    const start = async () => {
      setBusy(true); setError(null);
      try { const a = await portal.sgStart({ seasonId: starting.id, clubName: club }); setStarting(null); setClub(''); setOpen(a.id); }
      catch (e: any) { setError(e?.message || 'The application could not be started.'); } finally { setBusy(false); }
    };
    return (
      <Screen title={starting.name} onBack={() => setStarting(null)} footerNote={<Banner kind="error">{error}</Banner>} footer={<Button title="Start the application" busy={busy} onPress={start} />}>
        <Lede>{`Apply for grounds from ${day(starting.startsOn)} to ${day(starting.endsOn)}. You will need: ${starting.requiredDocuments.map((d: any) => d.label.toLowerCase()).join(', ') || 'nothing more'}.`}</Lede>
        <Field label="Club name" required value={club} onChangeText={setClub} />
      </Screen>
    );
  }
  return (
    <Screen title="Sportsground seasons" refreshing={false} onRefresh={load}>
      <Lede>Clubs apply here each season for the council's sportsgrounds, for training and matches.</Lede>
      <Banner kind="success">{done}</Banner>
      <Banner kind="error">{error}</Banner>
      {home === null ? <Loading label="Loading…" /> : <>
        <SectionTitle>Your applications</SectionTitle>
        {!(home.applications || []).length && <Text style={styles.muted}>No applications yet.</Text>}
        {(home.applications || []).map((a: any) => (
          <Card key={a.id} style={styles.block}><Text style={styles.name}>{a.clubName}</Text><Text style={styles.body}>{a.reference}, {a.season}. {a.statusLabel}</Text>
            <Button title={a.status === 'draft' ? 'Carry on' : 'Open'} variant="ghost" onPress={() => { setDone(null); setOpen(a.id); }} /></Card>
        ))}
        <SectionTitle>Seasons</SectionTitle>
        {!(home.seasons || []).length ? <EmptyState icon={<Ionicons name="football-outline" size={40} color={colors.brandLight} />} title="No season is open" body="When the council opens a season for applications, it appears here." />
          : (home.seasons || []).map((s: any) => (
            <Card key={s.id} style={styles.block}><Text style={styles.name}>{s.name}</Text><Text style={styles.muted}>{day(s.startsOn)} to {day(s.endsOn)}{s.applicationsClose ? `. Applications close ${day(s.applicationsClose)}` : ''}</Text>
              {s.open ? <Button title="Apply" variant="ghost" onPress={() => { setDone(null); setStarting(s); }} /> : <Text style={styles.muted}>Applications are closed.</Text>}</Card>))}
      </>}
    </Screen>
  );
}

function ApplicationView({ id, home, onBack }: { id: string; home: any; onBack: (m?: string) => void }) {
  const styles = useStyles();
  const [a, setA] = useState<any | null>(null);
  const [teams, setTeams] = useState<Team[]>([]);
  const [docType, setDocType] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null); const [note, setNote] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const take = (x: any) => { setA(x); setTeams((x.teams || []).map((t: any) => ({ name: t.name, ageGroup: t.ageGroup || '', need: t.need, sessions: String(t.sessions), durationMinutes: String(t.durationMinutes), preferredDays: t.preferredDays || [], preferredVenueIds: t.preferredVenueIds || [], preferredStart: t.preferredStart || '', needsLights: !!t.needsLights }))); };
  const load = useCallback(async () => { try { take(await portal.sgApplication(id)); } catch (e: any) { setError(e?.message || 'The application could not be loaded.'); } }, [id]);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const run = async (f: () => Promise<void>, fail: string) => { setBusy(true); setError(null); setNote(null); try { await f(); } catch (e: any) { setError(e?.message || fail); } finally { setBusy(false); } };
  const save = (quiet = false) => run(async () => { take(await portal.sgSave(id, { teams })); if (!quiet) setNote('Saved. You can carry on later.'); }, 'Could not save.');
  const setTeam = (i: number, patch: Partial<Team>) => setTeams(teams.map((t, j) => (j === i ? { ...t, ...patch } : t)));
  if (!a) return <Screen title="Application" onBack={() => onBack()}><Banner kind="error">{error}</Banner>{!error && <Loading label="Loading…" />}</Screen>;
  const grounds = (home?.grounds || []).filter((g: any) => g.seasonId === a.seasonId);
  const docTypes = Object.entries(home?.documentTypes || {}).map(([value, label]) => ({ value, label: String(label) }));
  return (
    <Screen title={a.clubName} onBack={() => onBack()} footerNote={<Banner kind="error">{error}</Banner>}
      footer={a.canEdit ? <View style={styles.row}><Button title="Save" variant="ghost" busy={busy} onPress={() => save()} style={styles.fill} />
        <Button title="Send" busy={busy} onPress={() => run(async () => { await portal.sgSave(id, { teams }); const r = await portal.sgSubmit(id); onBack(r.message); }, 'Could not send.')} style={styles.fill} /></View> : undefined}>
      <Banner kind="success">{note}</Banner>
      <Text style={styles.muted}>{a.reference}, {a.season}. {a.statusLabel}</Text>
      {!!a.decisionNote && <Text style={styles.body}>{a.decisionNote}</Text>}
      <SectionTitle>Teams</SectionTitle>
      {teams.map((t, i) => (
        <Card key={i} style={styles.block}>
          {a.canEdit ? <>
            <Field label="Team name" required value={t.name} onChangeText={(v) => setTeam(i, { name: v })} />
            <Field label="Age group" value={t.ageGroup} onChangeText={(v) => setTeam(i, { ageGroup: v })} placeholder="Under 12" />
            <FieldLabel>Training or matches</FieldLabel>
            <Select label="Training or matches" title="Training or matches" value={t.need} onChange={(v) => setTeam(i, { need: (v as any) || 'training' })} options={[{ value: 'training', label: 'Training' }, { value: 'match', label: 'Matches' }]} />
            <Field label="Sessions a week" keyboardType="number-pad" value={t.sessions} onChangeText={(v) => setTeam(i, { sessions: v })} />
            <Field label="Minutes each" keyboardType="number-pad" value={t.durationMinutes} onChangeText={(v) => setTeam(i, { durationMinutes: v })} />
            <Field label="Preferred start time" value={t.preferredStart} onChangeText={(v) => setTeam(i, { preferredStart: v })} placeholder="17:00" />
            <FieldLabel>Preferred days</FieldLabel>
            <View style={styles.wrap}>{DAYS.map((d, n) => <CheckRow key={d} label={d} value={t.preferredDays.includes(n)} onChange={(on) => setTeam(i, { preferredDays: on ? [...t.preferredDays, n] : t.preferredDays.filter((x) => x !== n) })} />)}</View>
            <FieldLabel>Preferred grounds</FieldLabel>
            {grounds.map((g: any) => <CheckRow key={g.id} label={`${g.name}${g.lit ? ' (lit)' : ''}`} value={t.preferredVenueIds.includes(g.id)} onChange={(on) => setTeam(i, { preferredVenueIds: on ? [...t.preferredVenueIds, g.id] : t.preferredVenueIds.filter((x) => x !== g.id) })} />)}
            <CheckRow label="Needs a lit ground" value={t.needsLights} onChange={(on) => setTeam(i, { needsLights: on })} />
            <Button title="Remove this team" variant="ghost" onPress={() => setTeams(teams.filter((_, j) => j !== i))} />
          </> : <>
            <Text style={styles.name}>{t.name}</Text><Text style={styles.body}>{t.ageGroup} {t.need}, {t.sessions} a week, {t.durationMinutes} minutes</Text>
            {((a.teams[i] || {}).allocations || []).map((x: any) => <Text key={x.id} style={styles.body}>{x.venue}, {DAYS[x.day]} {x.start} to {x.end}</Text>)}
          </>}
        </Card>
      ))}
      {a.canEdit && <Button title="Add a team" variant="ghost" onPress={() => setTeams([...teams, blankTeam()])} />}
      <SectionTitle>Documents</SectionTitle>
      {a.canEdit && <Text style={styles.muted}>Needed: {a.requiredDocuments.map((d: any) => d.label.toLowerCase()).join(', ') || 'nothing'}.</Text>}
      {(a.documents || []).map((d: any) => <View key={d.id} style={styles.rowBetween}><Text style={styles.body}>{d.docTypeLabel}: {d.fileName}</Text>
        {a.canEdit && <Button title="Remove" variant="ghost" onPress={() => run(async () => take(await portal.sgRemoveDocument(id, d.id)), 'Could not remove it.')} />}</View>)}
      {a.canEdit && <>
        <FieldLabel>What the document is</FieldLabel>
        <Select label="What the document is" title="What the document is" value={docType} onChange={setDocType} options={docTypes} />
        <Button title="Choose a file to add" variant="ghost" onPress={() => run(async () => { if (!docType) throw new Error('Say what the document is first.'); const f = await pickDocument(); if (!f) return; take(await portal.sgAddDocument(id, { docType, document: { dataBase64: f.dataBase64, contentType: f.contentType, filename: f.filename } })); setDocType(null); setNote('Document added.'); }, 'The document could not be added.')} />
      </>}
      {a.canWithdraw && <Button title="Withdraw the application" variant="ghost" busy={busy} onPress={() => run(async () => { await portal.sgWithdraw(id); onBack('Application withdrawn.'); }, 'Could not withdraw.')} />}
    </Screen>
  );
}

const useStyles = makeStyles(() => ({
  block: { marginBottom: spacing(3) },
  name: { ...type.label, color: colors.text, fontSize: fs(16) },
  body: { color: colors.text, fontSize: fs(14), marginTop: spacing(1) },
  muted: { color: colors.textDim, fontSize: fs(13), marginTop: spacing(1) },
  row: { flexDirection: 'row', gap: spacing(2) },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: spacing(1) },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing(2) },
  fill: { flex: 1 },
}));
