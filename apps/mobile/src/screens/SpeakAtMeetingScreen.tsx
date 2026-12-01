import React, { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { colors, spacing, type, makeStyles, fs } from '../theme';
import { Banner, Button, Card, EmptyState, Field, Lede, Loading, SectionTitle } from '../components/ui';
import { CheckRow, Select } from '../components/inputs';
import { Screen } from '../components/Screen';
import { Ionicons } from '../components/icons';
import { portal } from '../api/portal';
import type { AppScreenProps } from '../navigation/types';

/* =============================================================================
 * SPEAK AT A MEETING (build 21c), reached from Community Consultations.
 *
 * Registering to address a public meeting (the council, a committee, the local
 * planning panel or the traffic committee) on an item of its published agenda,
 * or in the public forum, until the council's cut-off. Only items the public
 * can see are offered, and nobody sees who else has registered.
 * ===========================================================================*/
const day = (v?: string | null) => (v ? new Date(`${String(v).slice(0, 10)}T00:00:00`).toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' }) : '');
const when = (v?: string | null) => (v ? new Date(v).toLocaleString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '');
const STATUS: Record<string, string> = { registered: 'Waiting for the council', confirmed: 'Confirmed', declined: 'Not able to speak', withdrawn: 'Withdrawn', spoke: 'Spoke', did_not_attend: 'Did not attend' };
const POSITIONS = [{ value: 'for', label: 'In support' }, { value: 'against', label: 'Against' }, { value: 'neutral', label: 'Neither, or a question' }];

export function SpeakAtMeetingScreen(_props: AppScreenProps<'SpeakAtMeeting'>) {
  const styles = useStyles();
  const [data, setData] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [meeting, setMeeting] = useState<any | null>(null);
  const [f, setF] = useState<Record<string, any>>({});
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => { try { setError(null); setData(await portal.mySpeaking()); } catch (e: any) { setData({ meetings: [], mine: [] }); setError(e?.message || 'Could not load the meetings.'); } }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const set = (k: string, v: any) => setF((p) => ({ ...p, [k]: v }));
  const send = async () => {
    setBusy(true); setError(null);
    try {
      const r = await portal.registerToSpeak({ meetingId: meeting.id, agendaItemId: f.item && f.item !== 'forum' ? f.item : null, position: f.position || 'neutral', summary: f.summary, organisation: f.organisation || undefined, attendOnline: !!f.online });
      setDone(`${r.speakerNumber}: you are registered to speak on ${r.item}. The council will confirm, and tell you how long you have.`);
      setMeeting(null); setF({}); load();
    } catch (e: any) { setError(e?.message || 'The registration could not be sent.'); } finally { setBusy(false); }
  };
  const withdraw = async (s: any) => { setError(null); try { await portal.withdrawSpeaking(s.id); setDone(`${s.speakerNumber} withdrawn.`); load(); } catch (e: any) { setError(e?.message || 'It could not be withdrawn.'); } };

  if (meeting) {
    const items = [{ value: 'forum', label: 'Public forum (not about an item)' }, ...meeting.items.map((i: any) => ({ value: i.id, label: `${i.itemNo ? i.itemNo + ' ' : ''}${i.title}` }))];
    return (
      <Screen title="Register to speak" onBack={() => setMeeting(null)} footerNote={<Banner kind="error">{error}</Banner>}
        footer={<View style={styles.row}><Button title="Cancel" variant="ghost" onPress={() => setMeeting(null)} style={styles.fill} /><Button title="Register" busy={busy} onPress={send} style={styles.fill} /></View>}>
        <Lede>{meeting.meetingType}: {meeting.title}, {day(meeting.meetingDate)} at {meeting.startTime}{meeting.location ? `, ${meeting.location}` : ''}. Registrations close {when(meeting.closesAt)}.</Lede>
        <Select label="What you will speak about" value={f.item || null} options={items} onChange={(v) => set('item', v)} placeholder="Choose an item" />
        <Select label="Your position" value={f.position || null} options={POSITIONS} onChange={(v) => set('position', v)} placeholder="Choose one" />
        <Field label="In a sentence or two, what you will say" multiline value={f.summary || ''} onChangeText={(v) => set('summary', v)} />
        <Field label="Speaking for a group (optional)" value={f.organisation || ''} onChangeText={(v) => set('organisation', v)} />
        <CheckRow label="I would like to speak online" value={!!f.online} onChange={(v) => set('online', v)} />
      </Screen>
    );
  }
  const meetings = data?.meetings || [], mine = data?.mine || [];
  return (
    <Screen title="Speak at a meeting" refreshing={false} onRefresh={load}>
      <Banner kind="success">{done}</Banner>
      <Banner kind="error">{error}</Banner>
      {data === null ? <Loading label="Loading…" /> : (<>
        <Lede>Address the council, a committee or a panel on an item of its agenda. Agendas appear here once they are published.</Lede>
        {!data.open && <Lede>The council does not take speaker registrations in the app yet.</Lede>}
        {data.open && !meetings.length && <EmptyState icon={<Ionicons name="calendar-outline" size={40} color={colors.brandLight} />} title="No agendas open" body="When the council publishes the agenda for a public meeting, it shows here." />}
        {data.open && meetings.map((m: any) => (
          <Card key={m.id} style={styles.block}>
            <Text style={styles.name}>{m.title}</Text>
            <Text style={styles.body}>{m.meetingType}, {day(m.meetingDate)} at {m.startTime}</Text>
            <Text style={styles.muted}>{m.items.length} public item{m.items.length === 1 ? '' : 's'}{m.canRegister ? `, registrations close ${when(m.closesAt)}` : ', registrations closed'}</Text>
            {m.canRegister && <Button title="Register to speak" variant="ghost" onPress={() => { setDone(null); setF({}); setMeeting(m); }} />}
          </Card>
        ))}
        <SectionTitle>My registrations</SectionTitle>
        {!mine.length && <Text style={styles.muted}>You have not registered to speak.</Text>}
        {mine.map((s: any) => (
          <Card key={s.id} style={styles.block}>
            <View style={styles.rowBetween}><Text style={styles.name}>{s.item}</Text><Text style={styles.status}>{STATUS[s.status] || s.status}</Text></View>
            <Text style={styles.body}>{s.meetingTitle}, {day(s.meetingDate)} at {s.startTime}</Text>
            <Text style={styles.muted}>{s.speakerNumber}</Text>
            {s.decisionNote && <Text style={styles.body}>{s.decisionNote}</Text>}
            {s.canWithdraw && <Button title="Withdraw" variant="ghost" onPress={() => withdraw(s)} />}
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
