import React, { useCallback, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, spacing, type, makeStyles, fs } from '../theme';
import { Banner, Button, Card, EmptyState, Lede, Loading, SectionTitle } from '../components/ui';
import { Screen } from '../components/Screen';
import { Ionicons } from '../components/icons';
import { useAuth } from '../auth/AuthContext';
import { portal } from '../api/portal';
import type { AppScreenProps } from '../navigation/types';

/* =============================================================================
 * MY VEHICLES (build 18a).
 *
 * The vehicles this resident is the registered operator of: plate, when the
 * registration runs to, the last inspection, and renewing in the app. A
 * renewal follows the same rule as at the counter: it needs a passed
 * inspection the council can still rely on, and it starts the day after the
 * current registration ends. Earlier operators of the vehicle are not shown.
 * ===========================================================================*/
const day = (v?: string | null) => (v ? new Date(`${String(v).slice(0, 10)}T00:00:00`).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const money = (n: any) => `$${Number(n || 0).toFixed(2)}`;

export function MyVehiclesScreen({ navigation }: AppScreenProps<'MyVehicles'>) {
  const styles = useStyles();
  const { isModuleOn } = useAuth();
  const [rows, setRows] = useState<any[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [renewing, setRenewing] = useState<any | null>(null);
  const [term, setTerm] = useState(12);
  const [quote, setQuote] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try { setError(null); setRows(await portal.myVehicles()); } catch (e: any) { setRows([]); setError(e?.message || 'Could not load your vehicles.'); }
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const pick = async (v: any, t: number) => {
    setRenewing(v); setTerm(t); setQuote(null); setError(null);
    try { setQuote(await portal.vehicleQuote(v.id, t)); } catch (e: any) { setError(e?.message || 'Could not work out the renewal.'); }
  };
  const renew = async () => {
    if (!renewing) return;
    setBusy(true); setError(null);
    try {
      await portal.renewVehicle(renewing.id, term);
      setDone(`${renewing.plate} is registered from ${day(quote?.from)} to ${day(quote?.to)}. The fee is on your account in My invoices.`);
      setRenewing(null); load();
    } catch (e: any) { setError(e?.message || 'The renewal could not be made.'); } finally { setBusy(false); }
  };

  if (renewing) {
    return (
      <Screen title={`Renew ${renewing.plate}`} onBack={() => setRenewing(null)} footerNote={<Banner kind="error">{error}</Banner>}
        footer={<View style={styles.row}><Button title="Cancel" variant="ghost" onPress={() => setRenewing(null)} style={styles.fill} /><Button title="Renew" busy={busy} disabled={!quote?.inspectionOk} onPress={renew} style={styles.fill} /></View>}>
        <Lede>Choose how long to register for. The new registration starts the day after the current one ends, so renewing early loses nothing.</Lede>
        <View style={styles.terms}>
          {[12, 6, 3].map((t) => (
            <Pressable key={t} accessibilityRole="button" accessibilityState={{ selected: term === t }} aria-selected={term === t} onPress={() => pick(renewing, t)} style={[styles.term, term === t && styles.termOn]}>
              <Text style={[styles.termText, term === t && styles.onBrand]}>{t} months</Text>
            </Pressable>
          ))}
        </View>
        {quote && (<Card style={styles.block}>
          <Text style={styles.body}>From {day(quote.from)} to {day(quote.to)}</Text>
          <Text style={styles.price}>{money(quote.fee)}</Text>
          {quote.inspectionOk ? <Text style={styles.muted}>Relies on the inspection passed on {day(quote.inspectionOn)}.</Text>
            : <Text style={styles.bad}>{quote.inspectionOn ? `The last passed inspection (${day(quote.inspectionOn)}) is too old to rely on.` : 'There is no passed inspection on record.'} The vehicle needs an inspection before it can be renewed.</Text>}
        </Card>)}
      </Screen>
    );
  }

  return (
    <Screen title="My vehicles" refreshing={false} onRefresh={load}>
      <Lede>The vehicles you are the registered operator of, and renewing their registration.</Lede>
      <Banner kind="success">{done}</Banner>
      <Banner kind="error">{error}</Banner>
      {rows === null ? <Loading label="Loading your vehicles…" /> : rows.length === 0 ? (
        <EmptyState icon={<Ionicons name="car-outline" size={40} color={colors.brandLight} />} title="No vehicles are registered to you"
          body="A vehicle shows here when the council’s registry records you as its registered operator. If one is missing, contact the council." />
      ) : rows.map((v) => (
        <Card key={v.id} style={styles.block}>
          <View style={styles.rowBetween}><Text style={styles.name}>{v.plate || 'No plate yet'}</Text><Text style={[styles.status, v.status !== 'registered' && styles.bad]}>{v.status === 'registered' ? 'Registered' : v.status === 'unregistered' ? 'Unregistered' : v.status.replace('_', ' ')}</Text></View>
          <Text style={styles.muted}>{[v.yearBuilt, v.make, v.model, v.colour].filter(Boolean).join(' ')} · {v.typeLabel}</Text>
          {!!v.registeredTo && <Text style={styles.body}>Registered until {day(v.registeredTo)}</Text>}
          {!!v.lastInspection && <Text style={styles.body}>Last inspection {day(v.lastInspection.on)}: {v.lastInspection.result === 'pass' ? 'passed' : `failed (${v.lastInspection.defects})`}</Text>}
          {v.canRenewInApp ? <Button title={v.registeredTo ? 'Renew registration' : 'Register'} onPress={() => { setDone(null); pick(v, 12); }} />
            : <Text style={styles.muted}>{!v.plate ? 'Number plates are issued at the council.' : !v.inspectionOk ? 'An inspection is needed before the next registration.' : ''}</Text>}
          {v.registrations.some((r: any) => Number(r.invoiceBalance) > 0.005) && isModuleOn('invoices') && <Button title="Pay in My invoices" variant="ghost" onPress={() => navigation.navigate('MyInvoices')} />}
        </Card>
      ))}
      {(rows || []).length > 0 && <SectionTitle>About inspections</SectionTitle>}
      {(rows || []).length > 0 && <Text style={styles.muted}>A registration relies on a passed roadworthy inspection the council can still rely on. Book one with an approved inspector, and it is recorded on the registry.</Text>}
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
  bad: { ...type.body, color: colors.danger, marginTop: 4 },
  status: { color: colors.brand, fontWeight: '700', fontSize: fs(12.5) },
  price: { color: colors.brand, fontWeight: '700', fontSize: fs(16), marginTop: 6 },
  terms: { flexDirection: 'row', gap: 8, marginTop: spacing(2) },
  term: { borderWidth: 1, borderColor: colors.brand, borderRadius: radius.sm, paddingHorizontal: 14, paddingVertical: 8 },
  termOn: { backgroundColor: colors.brand },
  termText: { color: colors.brand, fontWeight: '600' },
  onBrand: { color: colors.onBrand },
}));
