import React, { useCallback, useEffect, useState } from 'react';
import { useFocusEffect } from '@react-navigation/native';
import { Pressable, Text, View } from 'react-native';
import { colors, radius, spacing, type, makeStyles, fs } from '../theme';
import { Banner, Button, Card, Field, Lede, PrivacyNote, SectionTitle } from '../components/ui';
import { FieldLabel, Select } from '../components/inputs';
import { DateField } from '../components/Calendar';
import { Screen } from '../components/Screen';
import { portal, type ResidentApplication } from '../api/portal';
import type { AppScreenProps } from '../navigation/types';

/* =============================================================================
 * APPLYING FROM THE APP (16 November).
 *
 * Gloria: Animals, My pool, My premises and Fire safety "should allow a
 * customer to create applications/make registrations through the app". One
 * form, five kinds: register an animal, add a pool, book a pool barrier
 * inspection, register a food or health business, add a building for fire
 * safety statements. It goes to the council, an officer checks it and adds it
 * to the register, and the resident sees the decision on the screen they
 * applied from. Nothing goes straight onto a council register.
 *
 * The property list is only the properties the council's records link to this
 * resident; anything else is typed as an address.
 * ===========================================================================*/
export type ApplyKind = 'animal' | 'pool' | 'pool_inspection' | 'premises' | 'fire_building';
type Q = { key: string; label: string; kind: 'text' | 'textarea' | 'select' | 'yesno' | 'date' | 'futuredate'; required?: boolean; options?: Array<[string, string]>; hint?: string; keyboard?: 'default' | 'numeric' | 'email-address' };

const TITLE: Record<ApplyKind, string> = {
  animal: 'Register an animal', pool: 'Add my pool', pool_inspection: 'Book an inspection',
  premises: 'Register a business', fire_building: 'Add my building',
};
const LEDE: Record<ApplyKind, string> = {
  animal: 'Tell the council about a dog, cat or other animal you own. An officer checks the details and adds it to the register on your account, and it then shows under Animals. Lifetime registration of a cat or dog is completed on the NSW Pet Registry.',
  pool: 'Tell the council about a swimming pool or spa you own, so its barrier is on the council’s inspection programme. A pool must also be registered on the NSW Swimming Pool Register, which is separate.',
  pool_inspection: 'Ask the council to inspect your pool barrier, for example before you sell or lease the property. The council books a day and you see it here.',
  premises: 'Register a food business, hairdresser, beauty or skin penetration business, or another business the council inspects. An officer checks the details and adds it to the register, and it then shows under My premises.',
  fire_building: 'Tell the council about a building you own or manage that has fire safety measures, so you can lodge its annual fire safety statement in the app.',
};
const QUESTIONS: Record<ApplyKind, Q[]> = {
  animal: [
    { key: 'species', label: 'Animal', kind: 'select', required: true, options: [['dog', 'Dog'], ['cat', 'Cat'], ['other', 'Another animal']] },
    { key: 'name', label: 'Name', kind: 'text' },
    { key: 'microchip', label: 'Microchip number', kind: 'text', keyboard: 'numeric', hint: 'Give the name, the microchip number, or both.' },
    { key: 'breed', label: 'Breed', kind: 'text' },
    { key: 'colour', label: 'Colour', kind: 'text' },
    { key: 'sex', label: 'Sex', kind: 'select', options: [['male', 'Male'], ['female', 'Female'], ['unknown', 'Not sure']] },
    { key: 'desexed', label: 'Desexed', kind: 'yesno' },
    { key: 'dateOfBirth', label: 'Date of birth (an estimate is fine)', kind: 'date' },
  ],
  pool: [
    { key: 'poolKind', label: 'Kind of pool', kind: 'select', required: true, options: [['in_ground', 'In ground'], ['above_ground', 'Above ground'], ['indoor', 'Indoor'], ['spa_pool', 'Spa pool'], ['swim_spa', 'Swim spa'], ['portable', 'Portable'], ['other', 'Something else']] },
    { key: 'stateRegisterRef', label: 'NSW Swimming Pool Register number (if registered)', kind: 'text' },
    { key: 'barrierDetail', label: 'The barrier (fence, gate, walls)', kind: 'textarea' },
    { key: 'wantInspection', label: 'Would you like the council to inspect the barrier?', kind: 'yesno' },
  ],
  pool_inspection: [
    { key: 'reason', label: 'Why you would like an inspection', kind: 'select', options: [['Selling or leasing the property', 'Selling or leasing the property'], ['New pool or barrier work finished', 'New pool or barrier work finished'], ['Asked by the council', 'Asked by the council'], ['Other', 'Something else']] },
    { key: 'preferredFrom', label: 'Earliest date that suits', kind: 'futuredate' },
    { key: 'access', label: 'Getting in (gate code, dogs, who will be home)', kind: 'textarea' },
  ],
  premises: [
    { key: 'tradingName', label: 'Trading name (the name on the door)', kind: 'text', required: true },
    { key: 'premisesKind', label: 'Kind of business', kind: 'select', required: true, options: [['food_retail', 'Food shop, cafe or restaurant'], ['food_home', 'Home-based food business'], ['food_temporary', 'Temporary food stall'], ['mobile_food', 'Mobile food vehicle'], ['hairdresser_beauty', 'Hairdresser or beauty'], ['skin_penetration', 'Tattoo, piercing or other skin penetration'], ['public_pool', 'Public pool or spa'], ['cooling_tower', 'Cooling tower or warm water system'], ['caravan_park', 'Caravan park'], ['boarding_house', 'Boarding house'], ['other', 'Something else']] },
    { key: 'abn', label: 'ABN', kind: 'text', keyboard: 'numeric' },
    { key: 'proprietorName', label: 'Proprietor (if not you)', kind: 'text' },
    { key: 'openedOn', label: 'Date it opens or opened', kind: 'date' },
    { key: 'activities', label: 'What the business does', kind: 'textarea' },
  ],
  fire_building: [
    { key: 'name', label: 'Building name (for example the strata plan or business)', kind: 'text', required: true },
    { key: 'buildingClass', label: 'Building class (if known)', kind: 'text' },
    { key: 'scheduleReference', label: 'Development consent or certificate number', kind: 'text' },
    { key: 'scheduleDated', label: 'Date of the fire safety schedule', kind: 'date' },
    { key: 'managingAgent', label: 'Managing agent (if any)', kind: 'text' },
    { key: 'agentEmail', label: 'Managing agent email', kind: 'text', keyboard: 'email-address' },
  ],
};

export function ResidentApplyScreen({ navigation, route }: AppScreenProps<'ResidentApply'>) {
  const styles = useStyles();
  const kind = route.params.kind as ApplyKind;
  const [opts, setOpts] = useState<{ properties: Array<{ id: string; address: string }>; pools: Array<{ id: string; poolNumber: string; address: string }> } | null>(null);
  const [details, setDetails] = useState<Record<string, string>>({});
  const [propertyId, setPropertyId] = useState<string | null>(null);
  const [addressText, setAddressText] = useState('');
  const [poolId, setPoolId] = useState<string | null>(route.params.poolId || null);
  const [error, setError] = useState<string | null>(null);
  const [missing, setMissing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { portal.residentApplicationOptions().then(setOpts).catch(() => setOpts({ properties: [], pools: [] })); }, []);

  const submit = async () => {
    for (const q of QUESTIONS[kind]) if (q.required && !String(details[q.key] || '').trim()) { setMissing(q.key); setError(`“${q.label}” is required.`); return; }
    if (kind === 'animal' && !details.name?.trim() && !details.microchip?.trim()) { setMissing('name'); setError('Give the animal’s name or its microchip number.'); return; }
    if (kind === 'pool_inspection' && !poolId) { setMissing('__pool'); setError('Choose the pool.'); return; }
    if (kind !== 'pool_inspection' && !propertyId && !addressText.trim()) { setMissing('__place'); setError('Choose your property, or type the address.'); return; }
    setMissing(null); setError(null); setBusy(true);
    try {
      const body: Record<string, any> = { ...details };
      for (const k of ['desexed', 'wantInspection']) if (k in body) body[k] = body[k] === 'Yes';
      await portal.applyResident({ kind, details: body, propertyId: propertyId || undefined, addressText: propertyId ? undefined : addressText.trim() || undefined, poolId: poolId || undefined });
      // Back to the screen it came from, which lists it under Your applications.
      navigation.goBack();
    } catch (e: any) { setError(e?.message || 'The application could not be sent.'); }
    finally { setBusy(false); }
  };

  return (
    <Screen title={TITLE[kind]} onBack={() => navigation.goBack()} footerNote={<Banner kind="error">{error}</Banner>}
      footer={<View style={styles.row}><Button title="Cancel" variant="ghost" onPress={() => navigation.goBack()} style={styles.fill} /><Button title="Send to the council" busy={busy} onPress={submit} style={styles.fill} /></View>}>
      <Lede>{LEDE[kind]}</Lede>
      {kind === 'pool_inspection' ? (
        <View style={[styles.block, missing === '__pool' && styles.missing]}>
          <FieldLabel required>Pool</FieldLabel>
          <Select title="Pool" value={poolId} placeholder="Choose your pool…" options={(opts?.pools || []).map((p) => ({ value: p.id, label: `${p.address || p.poolNumber} (${p.poolNumber})` }))} onChange={setPoolId} />
        </View>
      ) : (
        <View style={[styles.block, missing === '__place' && styles.missing]}>
          <SectionTitle>Where</SectionTitle>
          {(opts?.properties || []).length > 0 && (<>
            <FieldLabel>Your property</FieldLabel>
            <Select title="Your property" value={propertyId} placeholder="Choose a property…" options={[...(opts?.properties || []).map((p) => ({ value: p.id, label: p.address })), { value: '', label: 'Somewhere else (type the address)' }]} onChange={(v) => setPropertyId(v || null)} />
          </>)}
          {!propertyId && <Field label="Address" value={addressText} onChangeText={setAddressText} invalid={missing === '__place'} placeholder="Street address, suburb" />}
        </View>
      )}
      {QUESTIONS[kind].map((q) => (
        <View key={q.key} style={[styles.block, missing === q.key && styles.missing]}>
          {q.kind === 'select' || q.kind === 'yesno' ? (<>
            <FieldLabel required={q.required}>{q.label}</FieldLabel>
            <Select title={q.label} value={details[q.key] || null} placeholder="Choose…"
              options={(q.kind === 'yesno' ? [['Yes', 'Yes'], ['No', 'No']] as Array<[string, string]> : q.options || []).map(([v, l]) => ({ value: v, label: l }))}
              onChange={(v) => setDetails((d) => ({ ...d, [q.key]: v || '' }))} />
          </>) : q.kind === 'date' || q.kind === 'futuredate' ? (<>
            <FieldLabel required={q.required}>{q.label}</FieldLabel>
            <DateField label={q.label} value={details[q.key] || null} onChange={(v) => setDetails((d) => ({ ...d, [q.key]: v }))} placeholder="DD/MM/YYYY" allowPast={q.kind === 'date'} />
          </>) : (
            <Field label={q.label} required={q.required} value={details[q.key] || ''} onChangeText={(v) => setDetails((d) => ({ ...d, [q.key]: v }))}
              keyboardType={q.keyboard || 'default'} multiline={q.kind === 'textarea'} invalid={missing === q.key} />
          )}
          {!!q.hint && <Text style={styles.hint}>{q.hint}</Text>}
        </View>
      ))}
      <PrivacyNote>Only you and the council staff who look after this see these details.</PrivacyNote>
    </Screen>
  );
}

/* ---- The resident's own applications, shown on the screen they applied from. */
const STATUS: Record<string, string> = { submitted: 'With the council', approved: 'Approved', declined: 'Not approved', withdrawn: 'Withdrawn' };
const shortDay = (v?: string | null) => (v ? new Date(`${String(v).slice(0, 10)}T00:00:00`).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' }) : '');

export function MyApplications({ kinds }: { kinds: ApplyKind[] }) {
  const styles = useStyles();
  const [rows, setRows] = useState<ResidentApplication[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () => portal.residentApplications(kinds).then((r) => { setError(null); setRows(r); }).catch((e: any) => { setRows([]); setError(e?.message || 'Could not load your applications.'); });
  // On focus, so an application just sent shows when the form closes.
  useFocusEffect(useCallback(() => { load(); }, [])); // eslint-disable-line react-hooks/exhaustive-deps
  const withdraw = async (a: ResidentApplication) => { try { await portal.withdrawResidentApplication(a.id); load(); } catch (e: any) { setError(e?.message || 'It could not be withdrawn.'); } };
  if (!rows || (rows.length === 0 && !error)) return null;
  return (
    <View style={styles.block}>
      <SectionTitle>Your applications</SectionTitle>
      <Banner kind="error">{error}</Banner>
      {rows.map((a) => (
        <Card key={a.id} style={styles.card}>
          <View style={styles.rowBetween}>
            <Text style={styles.name}>{a.label}</Text>
            <Text style={[styles.status, a.status === 'declined' && styles.bad]}>{STATUS[a.status] || a.status}</Text>
          </View>
          <Text style={styles.muted}>{a.reference}{a.details?.name || a.details?.tradingName ? ` · ${a.details.name || a.details.tradingName}` : ''}{a.address ? ` · ${a.address}` : ''}</Text>
          <Text style={styles.muted}>Sent {shortDay(a.createdAt)}</Text>
          {!!a.bookedFor && <Text style={styles.body}>Inspection booked for {shortDay(a.bookedFor)}</Text>}
          {a.status === 'approved' && !!a.createdRecordRef && <Text style={styles.body}>Added to the council’s register as {a.createdRecordRef}.</Text>}
          {!!a.decisionNote && <Text style={styles.body}>The council said: {a.decisionNote}</Text>}
          {a.status === 'submitted' && (
            <Pressable accessibilityRole="button" accessibilityLabel={`Withdraw ${a.label} ${a.reference}`} onPress={() => withdraw(a)} style={styles.link}>
              <Text style={styles.linkText}>Withdraw</Text>
            </Pressable>
          )}
        </Card>
      ))}
    </View>
  );
}

const useStyles = makeStyles(() => ({
  block: { marginTop: spacing(3) },
  card: { marginTop: spacing(2) },
  missing: { borderWidth: 1, borderColor: colors.danger, backgroundColor: colors.dangerBg, borderRadius: radius.md, padding: spacing(2) },
  row: { flexDirection: 'row', gap: 10 },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  fill: { flex: 1 },
  name: { ...type.body, fontWeight: '700', color: colors.text, flexShrink: 1 },
  muted: { ...type.small, color: colors.textDim, marginTop: 2 },
  body: { ...type.body, color: colors.text, marginTop: 4 },
  hint: { ...type.small, color: colors.textDim, marginTop: 4 },
  status: { color: colors.brand, fontWeight: '700', fontSize: fs(12.5) },
  bad: { color: colors.danger },
  link: { marginTop: spacing(2), alignSelf: 'flex-start' },
  linkText: { color: colors.brand, fontWeight: '700', fontSize: fs(13) },
}));
