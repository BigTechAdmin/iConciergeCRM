import React, { useCallback, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '../components/icons';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, shadow, spacing, tint, makeStyles, status, fs } from '../theme';
import { Banner, Button, EmptyState, Loading } from '../components/ui';
import { PillButton, PillRow } from '../components/inputs';
import { Screen } from '../components/Screen';
import { portal } from '../api/portal';
import { PortalAppointment } from '../api/types';
import { saveTextFile } from '../util/download';
import type { AppScreenProps } from '../navigation/types';

const dt = (v?: string | null) => v ? new Date(v).toLocaleString('en-AU', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';

// Resident-facing status wording + colour, matching the staff Concierge labels.
// A function, not a table: it reads the live theme each time, so a council
// theme that arrives while the app is open recolours these pills too.
const STATUS = (): Record<string, { label: string; bg: string; fg: string }> => ({
  pending_confirmation: { label: 'Pending confirmation', bg: status.draft.bg, fg: status.pending.fg },
  confirmed: { label: 'Confirmed', bg: status.new.bg, fg: status.new.fg },
  checked_in: { label: 'Checked in', bg: status.issued.bg, fg: status.issued.fg },
  checked_out: { label: 'Completed', bg: status.active.bg, fg: status.ok.fg },
  cancelled: { label: 'Cancelled', bg: status.final.bg, fg: status.final.fg },
  no_show: { label: 'Missed', bg: colors.dangerBg, fg: status.refused.fg },
});
const pillFor = (s: string) => STATUS()[s] || { label: s, bg: status.final.bg, fg: status.final.fg };
const isPast = (a: PortalAppointment) => new Date(a.endAt).getTime() < Date.now() || a.status === 'checked_out' || a.status === 'cancelled' || a.status === 'no_show';
const isCancellable = (a: PortalAppointment) => !isPast(a) && (a.status === 'pending_confirmation' || a.status === 'confirmed');

export function AppointmentsScreen({ navigation }: AppScreenProps<'Appointments'>) {
  const styles = useStyles();
  const [items, setItems] = useState<PortalAppointment[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try { setError(null); setItems(await portal.appointments()); }
    catch (e: any) { setError(e?.message || 'Could not load your appointments.'); setItems([]); }
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const onRefresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };

  const all = items || [];
  const upcoming = all.filter((a) => !isPast(a)).sort((a, b) => (a.startAt < b.startAt ? -1 : 1));
  const past = all.filter(isPast).sort((a, b) => (a.startAt > b.startAt ? -1 : 1));

  const addToCalendar = async (a: PortalAppointment) => {
    setError(null); setNotice(null);
    try {
      const r = await portal.appointmentIcs(a.id);
      await saveTextFile(r.filename, 'text/calendar', r.ics);
      setNotice(`Calendar invite for ${a.appointmentNumber} is ready.`);
    } catch (e: any) { setError(e?.message || 'Could not create the calendar invite.'); }
  };
  const cancel = async (a: PortalAppointment) => {
    setError(null); setNotice(null);
    try { await portal.cancelAppointment(a.id, 'Cancelled by resident'); setNotice(`Appointment ${a.appointmentNumber} cancelled.`); await load(); }
    catch (e: any) { setError(e?.message || 'Could not cancel the appointment.'); }
  };

  return (
    // "Appointments" is what the Home tile, the drawer and the staff module
    // toggle all call this, so it is what the screen has to be called. It was
    // "Concierge" until 11 November, renamed so it is not confused with "Ask the
    // Concierge", the automated assistant (Changes for Claude v1).
    <Screen title="Appointments" refreshing={refreshing} onRefresh={onRefresh}>
      <PillRow>
        <PillButton title="Request an appointment" onPress={() => navigation.navigate('RequestAppointment')} />
      </PillRow>
      <Banner kind="error">{error}</Banner>
      <Banner kind="success">{notice}</Banner>
      {items === null ? (
        <Loading label="Loading your appointments…" />
      ) : all.length === 0 ? (
        <EmptyState icon={<Ionicons name="time-outline" size={44} color={colors.brandLight} />}
          title="No appointments"
          body="Request an appointment with the council above, and it will appear here once you do." />
      ) : (
        <>
          {upcoming.length > 0 && <Text style={styles.section}>Upcoming</Text>}
          {upcoming.map((a) => <AppointmentCard key={a.id} a={a} onCalendar={() => addToCalendar(a)} onCancel={() => cancel(a)} />)}
          {past.length > 0 && <Text style={styles.section}>Past</Text>}
          {past.map((a) => <AppointmentCard key={a.id} a={a} onCalendar={() => addToCalendar(a)} onCancel={() => cancel(a)} />)}
        </>
      )}
    </Screen>
  );
}

function AppointmentCard({ a, onCalendar, onCancel }: { a: PortalAppointment; onCalendar: () => void; onCancel: () => void }) {
  const styles = useStyles();
  const pill = pillFor(a.status);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState<'cal' | 'cancel' | null>(null);
  const run = async (which: 'cal' | 'cancel', fn: () => Promise<void> | void) => { setBusy(which); try { await fn(); } finally { setBusy(null); setConfirming(false); } };
  return (
    <View style={styles.card}>
      <View style={styles.top}>
        <View style={styles.iconBox}><Ionicons name="time" size={22} color={tint.blue.fg} /></View>
        <View style={styles.fill}>
          <Text style={styles.reqNo}>{a.subject || 'Appointment'}</Text>
          <Text style={styles.subtitle} numberOfLines={2}>with {a.host || 'the council'}{a.hostTitle ? ` · ${a.hostTitle}` : ''}</Text>
        </View>
        <View style={[styles.pill, { backgroundColor: pill.bg }]}><Text style={[styles.pillText, { color: pill.fg }]}>{pill.label}</Text></View>
      </View>
      <View style={styles.divider} />
      <View style={styles.when}>
        <View><Text style={styles.wLabel}>When</Text><Text style={styles.wVal}>{dt(a.startAt)}</Text></View>
        <View><Text style={styles.wLabel}>Until</Text><Text style={styles.wVal}>{dt(a.endAt)}</Text></View>
      </View>
      {!!a.location && <Text style={styles.loc}><Ionicons name="location-outline" size={12} color={colors.textDim} /> {a.location}</Text>}
      <Text style={styles.ref}>Ref {a.appointmentNumber}</Text>

      {!isPast(a) && (
        confirming ? (
          <View style={styles.confirmBox}>
            <Text style={styles.confirmText}>Cancel this appointment?</Text>
            <View style={styles.actRow}>
              <Button title="Keep it" variant="ghost" onPress={() => setConfirming(false)} style={styles.fill} />
              <Button title="Yes, cancel" variant="danger" busy={busy === 'cancel'} onPress={() => run('cancel', onCancel)} style={styles.fill} />
            </View>
          </View>
        ) : (
          <View style={styles.actRow}>
            <Button title="Add to calendar" variant="ghost" busy={busy === 'cal'} onPress={() => run('cal', onCalendar)} style={styles.fill} />
            {isCancellable(a) && <Button title="Cancel" variant="danger" onPress={() => setConfirming(true)} style={styles.fill} />}
          </View>
        )
      )}
    </View>
  );
}

const useStyles = makeStyles(() => ({
  section: { fontSize: fs(12), fontWeight: '700', color: colors.textDim, textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: spacing(2), marginTop: spacing(1) },
  card: { backgroundColor: colors.card, borderRadius: radius.md, padding: spacing(4), marginBottom: spacing(3), ...shadow.card },
  top: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  iconBox: { width: 44, height: 44, borderRadius: 10, backgroundColor: tint.blue.bg, alignItems: 'center', justifyContent: 'center' },
  reqNo: { fontSize: fs(16), fontWeight: '600', color: colors.text },
  subtitle: { color: colors.textDim, fontSize: fs(13), marginTop: 2 },
  pill: { borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 3, alignSelf: 'flex-start' },
  pillText: { fontSize: fs(11), fontWeight: '600' },
  divider: { height: 1, backgroundColor: colors.line, marginVertical: spacing(3) },
  when: { flexDirection: 'row', justifyContent: 'space-between', gap: 12 },
  wLabel: { color: colors.textDim, fontSize: fs(11), fontWeight: '600' },
  wVal: { color: colors.text, fontSize: fs(13), marginTop: 2, fontWeight: '600' },
  loc: { color: colors.textDim, fontSize: fs(12.5), marginTop: spacing(2) },
  ref: { color: colors.textDim, fontSize: fs(11.5), marginTop: spacing(2) },
  actRow: { flexDirection: 'row', gap: 10, marginTop: spacing(3) },
  confirmBox: { marginTop: spacing(3), backgroundColor: colors.dangerBg, borderRadius: radius.sm, padding: spacing(3) },
  confirmText: { color: colors.danger, fontWeight: '600', fontSize: fs(13), marginBottom: spacing(2) },
  /* moved from inline styles (Styling R3) */
  fill: { flex: 1 },
}));
