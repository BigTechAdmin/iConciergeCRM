import React, { useCallback, useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { colors, spacing, type, makeStyles } from '../theme';
import { Banner, Button, Field } from '../components/ui';
import { Select } from '../components/inputs';
import { DateField } from '../components/Calendar';
import { portal } from '../api/portal';
import { RequestCard, day } from './FormsKit';

/* =============================================================================
 * MORE TIME (build 24), on a fire safety building in the app.
 *
 * Ask for more time to lodge the annual fire safety statement, or for a penalty
 * notice to be stayed while the work is finished. Only the resident's own
 * building, and the notices issued for it.
 * ===========================================================================*/
const STATUS: Record<string, string> = { lodged: 'With the council', granted: 'Granted', declined: 'Not granted', withdrawn: 'Withdrawn' };

export function FireTimePanel({ buildingId, onChanged }: { buildingId: string; onChanged?: () => void }) {
  const styles = useStyles();
  const [data, setData] = useState<any | null>(null);
  const [open, setOpen] = useState(false);
  const [f, setF] = useState<Record<string, any>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const load = useCallback(async () => { try { setData(await portal.myFireTime(buildingId)); } catch { setData(null); } }, [buildingId]);
  useEffect(() => { load(); }, [load]);
  const set = (k: string, v: any) => setF((p) => ({ ...p, [k]: v }));
  const send = async () => {
    setBusy(true); setError(null);
    try { const r = await portal.askFireTime(buildingId, { kind: f.kind, infringementId: f.infringementId, reason: f.reason, works: f.works, untilDate: f.untilDate }); setDone(`${r.requestNumber}: your request is with the council.`); setOpen(false); setF({}); await load(); onChanged?.(); }
    catch (e: any) { setError(e?.message || 'It could not be sent.'); } finally { setBusy(false); }
  };
  const withdraw = async (t: any) => { setError(null); try { await portal.withdrawFireTime(t.id); setDone(`${t.requestNumber} withdrawn.`); load(); } catch (e: any) { setError(e?.message || 'It could not be withdrawn.'); } };
  if (!data) return null;
  const kinds = [{ value: 'extension', label: 'More time to lodge the statement' }, ...(data.notices.length ? [{ value: 'stay', label: 'A stay of a penalty notice' }] : [])];
  return (
    <View style={styles.wrap}>
      <Text style={styles.heading}>Need more time?</Text>
      <Banner kind="success">{done}</Banner>
      <Banner kind="error">{error}</Banner>
      {!open ? <Button title="Ask for more time" variant="ghost" onPress={() => { setDone(null); setF({}); setOpen(true); }} /> : (<>
        <Select label="What you are asking for" value={f.kind || null} options={kinds} onChange={(v) => set('kind', v)} placeholder="Choose" />
        {f.kind === 'stay' && <Select label="Penalty notice" value={f.infringementId || null} options={data.notices.map((n: any) => ({ value: n.id, label: n.noticeNumber }))} onChange={(v) => set('infringementId', v)} placeholder="Choose the notice" />}
        <Field label="Why more time is needed" multiline value={f.reason || ''} onChangeText={(v) => set('reason', v)} />
        <Field label="The work being done, and who is doing it" multiline value={f.works || ''} onChangeText={(v) => set('works', v)} />
        <DateField label="The date you are asking for" value={f.untilDate || null} onChange={(v) => set('untilDate', v)} placeholder="DD/MM/YYYY" />
        <View style={styles.row}><Button title="Cancel" variant="ghost" onPress={() => setOpen(false)} style={styles.fill} /><Button title="Send" busy={busy} onPress={send} style={styles.fill} /></View>
      </>)}
      {data.requests.map((t: any) => (
        <RequestCard key={t.id} title={t.kind === 'extension' ? 'More time for the statement' : `Stay of notice ${t.noticeNumber}`} status={STATUS[t.status] || t.status}
          lines={[`${t.requestNumber}, asked until ${day(t.untilDate)}${t.grantedUntil ? `, granted until ${day(t.grantedUntil)}` : ''}`, t.decisionNote]} onWithdraw={t.canWithdraw ? () => withdraw(t) : undefined} />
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
