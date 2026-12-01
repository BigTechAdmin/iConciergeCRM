import React, { useCallback, useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { colors, spacing, type, makeStyles } from '../theme';
import { Banner, Button, Field } from '../components/ui';
import { DateField } from '../components/Calendar';
import { portal } from '../api/portal';
import { RequestCard, day } from './FormsKit';

/* =============================================================================
 * THE FINAL INSPECTION (build 24), on an approval in the app.
 *
 * When the work under an approval that needs inspecting is finished, the holder
 * asks for the final inspection here. The result shows here too, with the
 * certificate of compliance number once one is issued. Only the resident's
 * own approval.
 * ===========================================================================*/
const STATE: Record<string, string> = { asked: 'Asked for', booked: 'Booked', passed: 'Passed', failed: 'Not passed' };

export function FinalInspectionPanel({ permitId }: { permitId: string }) {
  const styles = useStyles();
  const [data, setData] = useState<any | null>(null);
  const [open, setOpen] = useState(false);
  const [f, setF] = useState<Record<string, any>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const load = useCallback(async () => { try { setData(await portal.myInspections(permitId)); } catch { setData(null); } }, [permitId]);
  useEffect(() => { load(); }, [load]);
  const send = async () => {
    setBusy(true); setError(null);
    try { await portal.askFinalInspection(permitId, { preferredDate: f.preferredDate, note: f.note }); setDone('Your request is with the council, which will tell you the day.'); setOpen(false); setF({}); await load(); }
    catch (e: any) { setError(e?.message || 'It could not be sent.'); } finally { setBusy(false); }
  };
  if (!data || !data.needsInspection) return null;
  return (
    <View style={styles.wrap}>
      <Text style={styles.heading}>Final inspection</Text>
      <Banner kind="success">{done}</Banner>
      <Banner kind="error">{error}</Banner>
      {data.canAsk && !open && <Button title="Ask for the final inspection" onPress={() => { setDone(null); setOpen(true); }} />}
      {open && <>
        <DateField label="Preferred day (optional)" value={f.preferredDate || null} onChange={(v) => setF((p) => ({ ...p, preferredDate: v }))} placeholder="DD/MM/YYYY" />
        <Field label="Anything the inspector should know (optional)" multiline value={f.note || ''} onChangeText={(v) => setF((p) => ({ ...p, note: v }))} />
        <View style={styles.row}><Button title="Cancel" variant="ghost" onPress={() => setOpen(false)} style={styles.fill} /><Button title="Send" busy={busy} onPress={send} style={styles.fill} /></View>
      </>}
      {data.inspections.map((i: any) => (
        <RequestCard key={i.id} title={i.inspectionType || 'Inspection'} status={STATE[i.state] || i.state}
          lines={[i.completedDate ? `Inspected ${day(i.completedDate)}` : i.scheduledDate ? `Booked for ${day(i.scheduledDate)}` : i.preferredDate ? `Preferred ${day(i.preferredDate)}` : 'Waiting for a day',
            i.certificateNumber ? `Certificate of compliance ${i.certificateNumber}` : null, i.notes]} />
      ))}
    </View>
  );
}

const useStyles = makeStyles(() => ({
  wrap: { marginTop: spacing(4) },
  heading: { ...type.body, fontWeight: '700', color: colors.text, marginBottom: spacing(2) },
  row: { flexDirection: 'row', gap: 10 },
  fill: { flex: 1 },
}));
