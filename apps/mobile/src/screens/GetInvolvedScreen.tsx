import React, { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { colors, spacing, type, makeStyles, fs } from '../theme';
import { Banner, Button, Card, Field, Lede, Loading, SectionTitle } from '../components/ui';
import { Select } from '../components/inputs';
import { Screen } from '../components/Screen';
import { portal } from '../api/portal';
import type { AppScreenProps } from '../navigation/types';

/* =============================================================================
 * GET INVOLVED (build 21c), reached from Community Consultations.
 *
 * Volunteering for one of the programs the council has switched on, and
 * nominating a person, place or event for a commemorative plaque. Only the
 * resident's own applications and nominations.
 * ===========================================================================*/
const VSTATUS: Record<string, string> = { lodged: 'With the council', accepted: 'Accepted', declined: 'Not this time', withdrawn: 'Withdrawn' };
const PSTATUS: Record<string, string> = { lodged: 'With the council', assessing: 'Being assessed', approved: 'Approved', declined: 'Not approved', installed: 'Installed', withdrawn: 'Withdrawn' };
const KINDS = [{ value: 'person', label: 'A person' }, { value: 'place', label: 'A place' }, { value: 'event', label: 'An event' }];

export function GetInvolvedScreen(_props: AppScreenProps<'GetInvolved'>) {
  const styles = useStyles();
  const [data, setData] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [mode, setMode] = useState<'volunteer' | 'plaque' | null>(null);
  const [f, setF] = useState<Record<string, any>>({});
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => { try { setError(null); setData(await portal.myGetInvolved()); } catch (e: any) { setData({ programs: [], applications: [], nominations: [] }); setError(e?.message || 'Could not load this.'); } }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const set = (k: string, v: any) => setF((p) => ({ ...p, [k]: v }));
  const send = async () => {
    setBusy(true); setError(null);
    try {
      if (mode === 'volunteer') { const r = await portal.applyToVolunteer({ programId: f.programId, availability: f.availability, experience: f.experience || undefined, checksHeld: f.checksHeld || undefined }); setDone(`${r.applicationNumber}: thank you. The ${r.program} coordinator will be in touch.`); }
      else { const r = await portal.nominatePlaque({ kind: f.kind, honouring: f.honouring, proposedLocation: f.proposedLocation || undefined, citation: f.citation, connection: f.connection || undefined }); setDone(`${r.nominationNumber}: your nomination is with the council.`); }
      setMode(null); setF({}); load();
    } catch (e: any) { setError(e?.message || 'It could not be sent.'); } finally { setBusy(false); }
  };
  const withdraw = async (fn: () => Promise<any>, ref: string) => { setError(null); try { await fn(); setDone(`${ref} withdrawn.`); load(); } catch (e: any) { setError(e?.message || 'It could not be withdrawn.'); } };

  if (mode) {
    const program = (data?.programs || []).find((p: any) => p.id === f.programId);
    return (
      <Screen title={mode === 'volunteer' ? 'Volunteer' : 'Nominate a plaque'} onBack={() => setMode(null)} footerNote={<Banner kind="error">{error}</Banner>}
        footer={<View style={styles.row}><Button title="Cancel" variant="ghost" onPress={() => setMode(null)} style={styles.fill} /><Button title="Send" busy={busy} onPress={send} style={styles.fill} /></View>}>
        {mode === 'volunteer' ? <>
          <Select label="Program" value={f.programId || null} options={(data?.programs || []).map((p: any) => ({ value: p.id, label: p.name }))} onChange={(v) => set('programId', v)} placeholder="Choose a program" />
          {program && <Lede>{program.description}{program.checksNeeded ? ` Checks needed: ${program.checksNeeded}.` : ''}</Lede>}
          <Field label="When you are available" value={f.availability || ''} onChangeText={(v) => set('availability', v)} placeholder="For example, Saturday mornings" />
          <Field label="Relevant experience (optional)" multiline value={f.experience || ''} onChangeText={(v) => set('experience', v)} />
          {program?.checksNeeded && <Field label="Checks you already hold (optional)" value={f.checksHeld || ''} onChangeText={(v) => set('checksHeld', v)} />}
        </> : <>
          <Lede>Put forward a person, place or event for a commemorative plaque. The council assesses each one against its policy.</Lede>
          <Select label="Honouring" value={f.kind || null} options={KINDS} onChange={(v) => set('kind', v)} placeholder="Choose one" />
          <Field label="Who or what" value={f.honouring || ''} onChangeText={(v) => set('honouring', v)} />
          <Field label="Why they should be commemorated" multiline value={f.citation || ''} onChangeText={(v) => set('citation', v)} />
          <Field label="Where the plaque could go (optional)" value={f.proposedLocation || ''} onChangeText={(v) => set('proposedLocation', v)} />
          <Field label="Your connection (optional)" value={f.connection || ''} onChangeText={(v) => set('connection', v)} />
        </>}
      </Screen>
    );
  }
  return (
    <Screen title="Get involved" refreshing={false} onRefresh={load}>
      <Banner kind="success">{done}</Banner>
      <Banner kind="error">{error}</Banner>
      {data === null ? <Loading label="Loading…" /> : (<>
        <Lede>Volunteer with the council, or nominate someone or something for a commemorative plaque.</Lede>
        <View style={styles.row}>
          {data.programs.length > 0 && <Button title="Volunteer" onPress={() => { setDone(null); setF({}); setMode('volunteer'); }} style={styles.fill} />}
          <Button title="Nominate a plaque" variant="ghost" onPress={() => { setDone(null); setF({}); setMode('plaque'); }} style={styles.fill} />
        </View>
        {!data.programs.length && <Text style={styles.muted}>The council is not taking volunteer applications in the app just now.</Text>}
        <SectionTitle>My applications and nominations</SectionTitle>
        {!data.applications.length && !data.nominations.length && <Text style={styles.muted}>Nothing yet.</Text>}
        {data.applications.map((a: any) => (
          <Card key={a.id} style={styles.block}>
            <View style={styles.rowBetween}><Text style={styles.name}>Volunteering: {a.program}</Text><Text style={styles.status}>{VSTATUS[a.status] || a.status}</Text></View>
            <Text style={styles.muted}>{a.applicationNumber}{a.memberNumber ? `, volunteer ${a.memberNumber}` : ''}</Text>
            {a.decisionNote && <Text style={styles.body}>{a.decisionNote}</Text>}
            {a.canWithdraw && <Button title="Withdraw" variant="ghost" onPress={() => withdraw(() => portal.withdrawVolunteering(a.id), a.applicationNumber)} />}
          </Card>
        ))}
        {data.nominations.map((n: any) => (
          <Card key={n.id} style={styles.block}>
            <View style={styles.rowBetween}><Text style={styles.name}>Plaque: {n.honouring}</Text><Text style={styles.status}>{PSTATUS[n.status] || n.status}</Text></View>
            <Text style={styles.muted}>{n.nominationNumber}</Text>
            {n.decisionNote && <Text style={styles.body}>{n.decisionNote}</Text>}
            {n.canWithdraw && <Button title="Withdraw" variant="ghost" onPress={() => withdraw(() => portal.withdrawPlaque(n.id), n.nominationNumber)} />}
          </Card>
        ))}
      </>)}
    </Screen>
  );
}

const useStyles = makeStyles(() => ({
  block: { marginTop: spacing(3) },
  row: { flexDirection: 'row', gap: 10 },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  fill: { flex: 1 },
  name: { ...type.body, fontWeight: '700', color: colors.text, flexShrink: 1 },
  muted: { ...type.small, color: colors.textDim, marginTop: 4 },
  body: { ...type.body, color: colors.text, marginTop: 4 },
  status: { color: colors.brand, fontWeight: '700', fontSize: fs(12.5) },
}));
