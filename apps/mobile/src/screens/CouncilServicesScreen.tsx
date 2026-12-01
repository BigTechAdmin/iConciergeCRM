import React, { useCallback, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, spacing, type, makeStyles, fs } from '../theme';
import { Banner, Button, Card, EmptyState, Field, Lede, Loading, SectionTitle, PrivacyNote } from '../components/ui';
import { FieldLabel, Select } from '../components/inputs';
import { DateField } from '../components/Calendar';
import { Screen } from '../components/Screen';
import { Ionicons } from '../components/icons';
import { useAuth } from '../auth/AuthContext';
import { portal } from '../api/portal';
import type { AppScreenProps } from '../navigation/types';

/* =============================================================================
 * COUNCIL SERVICES (14 November, Changes for Claude v4).
 *
 * The licences, accounts, bookings and memberships the council offers in the
 * app: a library membership, a pool season pass, a seat on the community bus,
 * a liquor licence renewal, an electricity account. The resident sees the ones
 * they hold (and only theirs), applies for another, and pays any fee in My
 * invoices, where the council's other accounts are paid.
 *
 * Only services the council has confirmed are offered. A booking shows the
 * places left on each day before the resident chooses one.
 *
 * 20 NOVEMBER 2026 (build 29). How to apply was hard to see: one button among
 * eight that looked the same. Now the screen opens with "Apply for a service",
 * then the resident's own services, then the registers (vehicles, licence,
 * business, land titles and the enterprises) as rows that say what can be done
 * in each. The list of services is grouped under plain headings, each card
 * ends in "Apply", and the registers are offered there too, so a vehicle
 * registration or a business name is found from the same place.
 * ===========================================================================*/
type Svc = { id: string; name: string; category: string; kind: string; description?: string; fields: any[]; feeLabel?: string; feeAmount?: number | null; unitLabel?: string | null; unitRate?: number | null; termMonths?: number | null; billingCycle?: string | null; requiresApproval: boolean; documentsNote?: string; dailyCapacity?: number | null };
type Mine = { id: string; reference: string; typeName: string; kind: string; status: string; startsOn?: string | null; expiresOn?: string | null; bookedFor?: string | null; quantity?: number | null; decisionNote?: string | null; invoiceNumber?: string | null; invoiceBalance?: number | null };
const money = (n: any) => `$${Number(n || 0).toFixed(2)}`;
const day = (v?: string | null) => (v ? new Date(`${v}T00:00:00`).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const STATUS: Record<string, string> = { applied: 'With the council', active: 'Current', suspended: 'Suspended', expired: 'Expired', cancelled: 'Cancelled', declined: 'Not approved', completed: 'Completed' };
/** A one-off application is "Approved" while the council acts on it, then "Done". */
const statusOf = (m: { status: string; kind: string }) => (m.kind === 'request' && m.status === 'active' ? 'Approved' : m.kind === 'request' && m.status === 'completed' ? 'Done' : STATUS[m.status] || m.status);
const KIND: Record<string, string> = { licence: 'Licence or registration', account: 'Account', booking: 'Booking', membership: 'Membership or card', request: 'Application or notice' };
/** Plain headings for the groups the council's services sit in. */
const HEADING: Record<string, string> = { Utilities: 'Electricity, telephone and internet', 'Registry and licensing': 'Registrations, licences and lodgements', 'Council enterprises': 'Council enterprises' };
/** The registers that have a screen of their own, said by what can be done in each. */
const REGISTERS: Array<{ route: 'LandTitles' | 'MyVehicles' | 'MyLicence' | 'MyBusiness' | 'MyWorkersComp' | 'MyEnterprises' | 'MyEnterpriseServices'; title: string; sub: string; icon: any }> = [
  { route: 'MyVehicles', title: 'My vehicles', sub: 'Register a vehicle, renew or transfer a registration', icon: 'car-outline' },
  { route: 'MyLicence', title: 'My licence', sub: 'Your driver licence and photo identity card', icon: 'id-card-outline' },
  { route: 'MyBusiness', title: 'My business', sub: 'Apply for a business name, see your liquor licences', icon: 'briefcase-outline' },
  { route: 'LandTitles', title: 'My land titles', sub: 'Titles in your name and title searches', icon: 'map-outline' },
  { route: 'MyWorkersComp', title: 'Workers compensation', sub: 'Employer policies, wage declarations and your claims', icon: 'shield-checkmark-outline' },
  { route: 'MyEnterprises', title: 'Timber and trade accounts', sub: 'Order treated timber, see your trade accounts', icon: 'construct-outline' },
  { route: 'MyEnterpriseServices', title: 'Cargo, landings and radio', sub: 'Cargo by lighter, airport landings and radio advertising', icon: 'boat-outline' },
];

export function CouncilServicesScreen({ navigation }: AppScreenProps<'CouncilServices'>) {
  const styles = useStyles();
  const { isModuleOn } = useAuth();
  const [mine, setMine] = useState<Mine[] | null>(null);
  const [types, setTypes] = useState<Svc[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [step, setStep] = useState<'list' | 'choose' | 'form'>('list');
  const [svc, setSvc] = useState<Svc | null>(null);
  const [details, setDetails] = useState<Record<string, string>>({});
  const [bookedFor, setBookedFor] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [days, setDays] = useState<Array<{ date: string; left: number | null }> | null>(null);
  const [missing, setMissing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setError(null);
      const [m, t] = await Promise.all([portal.councilServicesMine(), portal.councilServiceTypes()]);
      setMine(m); setTypes(t);
    } catch (e: any) { setError(e?.message || 'Could not load your utilities, registrations and licences.'); setMine([]); setTypes([]); }
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  const choose = async (s: Svc) => {
    setSvc(s); setDetails({}); setBookedFor(''); setQuantity('1'); setMissing(null); setError(null); setDays(null); setStep('form');
    if (s.kind === 'booking') portal.councilServiceAvailability(s.id).then(setDays).catch(() => setDays([]));
  };
  const back = () => { setError(null); if (step === 'form') setStep('choose'); else setStep('list'); };

  const submit = async () => {
    if (!svc) return;
    for (const f of svc.fields || []) if (f.required && !String(details[f.key] || '').trim()) { setMissing(f.key); setError(`“${f.label}” is required.`); return; }
    if (svc.kind === 'booking' && !bookedFor) { setMissing('__date'); setError('Choose the date.'); return; }
    setMissing(null); setError(null); setBusy(true);
    try {
      const r = await portal.applyCouncilService({ typeId: svc.id, details, bookedFor: bookedFor || undefined, quantity: svc.kind === 'booking' ? Number(quantity) || 1 : undefined });
      setDone(r.status === 'active'
        ? `${svc.name} ${r.reference} is confirmed.${svc.feeAmount || svc.unitRate ? ' Any fee is on your account in My invoices.' : ''}`
        : `${svc.name} ${r.reference} has been sent to the council. We will let you know when it has been decided.`);
      setStep('list'); setSvc(null); load();
    } catch (e: any) { setError(e?.message || 'The application could not be sent.'); }
    finally { setBusy(false); }
  };

  // ---- choose a service -------------------------------------------------------
  const registerRow = (r: (typeof REGISTERS)[number]) => (
    <Pressable key={r.route} accessibilityRole="button" accessibilityLabel={`${r.title}. ${r.sub}`} onPress={() => navigation.navigate(r.route as any)} style={({ pressed }) => [styles.row2, pressed && styles.pressed]}>
      <View style={styles.rowIcon}><Ionicons name={r.icon} size={22} color={colors.brand} /></View>
      <View style={styles.fill}><Text style={styles.svcName}>{r.title}</Text><Text style={styles.muted}>{r.sub}</Text></View>
      <Ionicons name="chevron-forward" size={18} color={colors.textDim} />
    </Pressable>
  );

  if (step === 'choose') {
    // Utilities first, then registrations, then the enterprises, then anything else.
    const order = Object.keys(HEADING);
    const cats = Array.from(new Set((types || []).map((t) => t.category))).sort((a, b) => ((order.indexOf(a) + 1) || 99) - ((order.indexOf(b) + 1) || 99) || a.localeCompare(b));
    return (
      <Screen title="Apply for a service" onBack={back}>
        <Lede>Choose the service you want. Each one says what it is, what it costs and whether the council decides it.</Lede>
        <Banner kind="error">{error}</Banner>
        {types === null && <Loading label="Loading the services…" />}
        {types !== null && types.length === 0 && <EmptyState icon={<Ionicons name="apps-outline" size={44} color={colors.brandLight} />} title="Nothing to apply for here yet" body="The council has not offered these services in the app yet. The registers below still work, or contact the council." />}
        {cats.map((c) => (
          <View key={c}>
            <SectionTitle>{HEADING[c] || c}</SectionTitle>
            {(types || []).filter((t) => t.category === c).map((t) => (
              <Pressable key={t.id} accessibilityRole="button" accessibilityLabel={`Apply for ${t.name}. ${KIND[t.kind] || ''}. ${priceLine(t)}`} onPress={() => choose(t)} style={({ pressed }) => [styles.svc, pressed && styles.pressed]}>
                <Text style={styles.kind}>{KIND[t.kind] || t.kind}</Text>
                <Text style={styles.svcName}>{t.name}</Text>
                {!!t.description && <Text style={styles.muted}>{t.description}</Text>}
                <Text style={styles.price}>{priceLine(t)}</Text>
                <View style={styles.applyRow}><Text style={styles.applyText}>Apply</Text><Ionicons name="chevron-forward" size={16} color={colors.brand} /></View>
              </Pressable>
            ))}
          </View>
        ))}
        <SectionTitle>Vehicles, licences, businesses and land titles</SectionTitle>
        <Text style={styles.mutedBlock}>These have a screen of their own, where you apply and see what you hold.</Text>
        {REGISTERS.map(registerRow)}
      </Screen>
    );
  }

  if (step === 'form' && svc) {
    return (
      <Screen title={svc.name} onBack={back} footerNote={<Banner kind="error">{error}</Banner>}
        footer={<View style={styles.row}><Button title="Back" variant="ghost" onPress={back} style={styles.fill} /><Button title={svc.requiresApproval ? 'Send to the council' : 'Confirm'} busy={busy} onPress={submit} style={styles.fill} /></View>}>
        {!!svc.description && <Lede>{svc.description}</Lede>}
        <Text style={styles.price}>{priceLine(svc)}</Text>
        <Banner kind="info">{svc.requiresApproval ? 'When you send this, an officer looks at it and decides. You will see the decision here, under Your services.' : 'This is confirmed as soon as you send it.'}</Banner>
        {!!svc.documentsNote && <Banner kind="info">{svc.documentsNote}</Banner>}
        {svc.kind === 'booking' && (
          <View style={[styles.block, missing === '__date' && styles.missing]}>
            <FieldLabel required>Date</FieldLabel>
            <DateField label="Date" value={bookedFor || null} onChange={setBookedFor} placeholder="Choose a date" />
            {/* Places left on each of the next days, so a full day is not chosen. */}
            {days && days.some((d) => d.left != null) && (
              <View style={styles.days}>
                {days.slice(0, 14).map((d) => (
                  <Pressable key={d.date} accessibilityRole="button" disabled={d.left === 0} accessibilityLabel={`${day(d.date)}, ${d.left === 0 ? 'full' : `${d.left} left`}`}
                    accessibilityState={{ disabled: d.left === 0, selected: bookedFor === d.date }} aria-disabled={d.left === 0} aria-selected={bookedFor === d.date}
                    onPress={() => setBookedFor(d.date)} style={[styles.dayChip, bookedFor === d.date && styles.dayOn, d.left === 0 && styles.dayFull]}>
                    <Text style={[styles.dayText, bookedFor === d.date && styles.onBrand]}>{new Date(`${d.date}T00:00:00`).toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' })}</Text>
                    <Text style={[styles.dayLeft, bookedFor === d.date && styles.onBrand]}>{d.left === 0 ? 'Full' : `${d.left} left`}</Text>
                  </Pressable>
                ))}
              </View>
            )}
            <Field label={svc.unitLabel ? `Number of ${svc.unitLabel}s` : 'How many'} value={quantity} onChangeText={setQuantity} keyboardType="number-pad" />
          </View>
        )}
        {(svc.fields || []).map((f: any) => (
          <View key={f.key} style={[styles.block, missing === f.key && styles.missing]}>
            {f.type === 'select' || f.type === 'yesno' ? (<>
              <FieldLabel required={f.required}>{f.label}</FieldLabel>
              <Select title={f.label} value={details[f.key] || null} options={(f.type === 'yesno' ? ['Yes', 'No'] : f.options || []).map((o: string) => ({ value: o, label: o }))} onChange={(v) => setDetails((d) => ({ ...d, [f.key]: v || '' }))} placeholder="Choose…" />
            </>) : f.type === 'date' ? (<>
              <FieldLabel required={f.required}>{f.label}</FieldLabel>
              <DateField label={f.label} value={details[f.key] || null} onChange={(v) => setDetails((d) => ({ ...d, [f.key]: v }))} placeholder="DD/MM/YYYY" allowPast />
            </>) : (
              <Field label={f.label} required={f.required} value={details[f.key] || ''} onChangeText={(v) => setDetails((d) => ({ ...d, [f.key]: v }))}
                keyboardType={f.type === 'number' ? 'numeric' : 'default'} multiline={f.type === 'textarea'} invalid={missing === f.key} />
            )}
          </View>
        ))}
        <PrivacyNote>Only you and the council staff who look after this service see these details.</PrivacyNote>
      </Screen>
    );
  }

  // ---- the services I hold ---------------------------------------------------------
  const owing = (mine || []).filter((m) => Number(m.invoiceBalance) > 0.005);
  const offered = (types || []).length;
  return (
    <Screen title="Utilities & Registry" refreshing={false} onRefresh={load}>
      <Lede>Apply for a council service, and see the accounts, registrations and licences you hold.</Lede>
      <Banner kind="success">{done}</Banner>
      <Banner kind="error">{error}</Banner>
      <Card style={styles.applyCard}>
        <Text style={styles.applyTitle}>Apply online</Text>
        <Text style={styles.muted}>{offered > 0 ? `${offered} ${offered === 1 ? 'service' : 'services'} you can apply for here, such as electricity, telephone and internet, solar and registrations.` : 'Electricity, telephone and internet, solar, registrations and more, once the council offers them here.'}</Text>
        <Button title="Apply for a service" onPress={() => { setDone(null); setStep('choose'); }} style={styles.applyBtn} />
      </Card>
      {owing.length > 0 && isModuleOn('invoices') && (
        <Card style={styles.block}>
          <Text style={styles.svcName}>{owing.length === 1 ? 'One fee is owing' : `${owing.length} fees are owing`}</Text>
          <Text style={styles.muted}>Fees for these services are on your council account.</Text>
          <Button title="Pay in My invoices" variant="ghost" onPress={() => navigation.navigate('MyInvoices')} />
        </Card>
      )}
      <SectionTitle>Your services</SectionTitle>
      {mine === null ? <Loading label="Loading your services…" /> : mine.length === 0 ? (
        <Text style={styles.mutedBlock}>Nothing yet. The services you apply for here appear in this list with where they are up to.</Text>
      ) : mine.map((m) => (
        <Card key={m.id} style={styles.block}>
          <View style={styles.rowBetween}>
            <Text style={[styles.svcName, styles.fill]}>{m.typeName}</Text>
            <Text style={styles.status}>{statusOf(m)}</Text>
          </View>
          <Text style={styles.muted}>{m.reference} · {KIND[m.kind] || m.kind}</Text>
          {!!m.bookedFor && <Text style={styles.body}>Booked for {day(m.bookedFor)}{m.quantity ? ` · ${m.quantity}` : ''}</Text>}
          {!!m.expiresOn && <Text style={styles.body}>{m.status === 'expired' ? 'Expired' : 'Current until'} {day(m.expiresOn)}</Text>}
          {!!m.invoiceNumber && <Text style={styles.body}>Invoice {m.invoiceNumber}: {Number(m.invoiceBalance) > 0.005 ? `${money(m.invoiceBalance)} owing` : 'paid'}</Text>}
          {!!m.decisionNote && m.status === 'declined' && <Text style={styles.body}>The council said: {m.decisionNote}</Text>}
        </Card>
      ))}
      {/* The registers with a screen of their own (17a to 20b), each said by
          what can be done there: My land titles navigate('LandTitles'), My
          vehicles navigate('MyVehicles'), My licence navigate('MyLicence'), My
          business navigate('MyBusiness'), Workers compensation
          navigate('MyWorkersComp'), Timber and trade accounts
          navigate('MyEnterprises'), Cargo, landings and radio
          navigate('MyEnterpriseServices'). */}
      <SectionTitle>Vehicles, licences, businesses and land titles</SectionTitle>
      {REGISTERS.map(registerRow)}
    </Screen>
  );
}

function priceLine(t: Svc): string {
  const per = t.billingCycle ? { monthly: 'a month', quarterly: 'a quarter', half_yearly: 'every six months', annual: 'a year' }[t.billingCycle] || '' : '';
  const parts: string[] = [];
  /* A booking is charged by the unit when it has a unit rate, so it shows that
     alone; anything else shows its fee, and an account its rate per unit too. */
  const byUnit = t.unitRate != null && Number(t.unitRate) > 0;
  if (t.kind === 'booking' && byUnit) parts.push(`${t.feeLabel || 'Charge'}: ${money(t.unitRate)} a ${t.unitLabel || 'unit'}`);
  else {
    if (t.feeAmount != null && Number(t.feeAmount) > 0) parts.push(`${t.feeLabel || 'Fee'}: ${money(t.feeAmount)}${per ? ` ${per}` : ''}`);
    if (byUnit) parts.push(`${money(t.unitRate)} a ${t.unitLabel || 'unit'}`);
  }
  if (!parts.length) parts.push('No fee');
  if (t.termMonths) parts.push(`lasts ${t.termMonths} months`);
  if (t.requiresApproval) parts.push('the council decides each application');
  return parts.join(' · ');
}

const useStyles = makeStyles(() => ({
  svc: { borderWidth: 1, borderColor: colors.line, borderRadius: radius.md, padding: spacing(3), marginBottom: spacing(2), backgroundColor: colors.white },
  kind: { color: colors.textDim, fontSize: fs(11.5), fontWeight: '600', textTransform: 'uppercase', letterSpacing: 0.4, marginBottom: 2 },
  applyRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 2, borderTopWidth: 1, borderTopColor: colors.line, paddingTop: spacing(2) },
  applyText: { color: colors.brand, fontWeight: '700', fontSize: fs(14) },
  applyCard: { marginTop: spacing(2), borderLeftWidth: 4, borderLeftColor: colors.brand },
  applyTitle: { ...type.body, fontWeight: '700', color: colors.text, fontSize: fs(17) },
  applyBtn: { marginTop: spacing(3) },
  row2: { flexDirection: 'row', alignItems: 'center', gap: 12, borderWidth: 1, borderColor: colors.line, borderRadius: radius.md, padding: spacing(3), marginBottom: spacing(2), backgroundColor: colors.white, minHeight: 64 },
  rowIcon: { width: 40, height: 40, borderRadius: radius.md, backgroundColor: colors.brandWash, alignItems: 'center', justifyContent: 'center' },
  mutedBlock: { ...type.small, color: colors.textDim, marginBottom: spacing(2) },
  pressed: { opacity: 0.85 },
  svcName: { ...type.body, fontWeight: '700', color: colors.text },
  muted: { ...type.small, color: colors.textDim, marginTop: 2 },
  body: { ...type.body, color: colors.text, marginTop: 4 },
  price: { color: colors.brand, fontWeight: '600', fontSize: fs(13), marginTop: 6, marginBottom: spacing(2) },
  status: { color: colors.brand, fontWeight: '700', fontSize: fs(12.5) },
  block: { marginTop: spacing(3) },
  missing: { borderWidth: 1, borderColor: colors.danger, backgroundColor: colors.dangerBg, borderRadius: radius.md, padding: spacing(2) },
  row: { flexDirection: 'row', gap: 10 },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  fill: { flex: 1 },
  days: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: spacing(2), marginBottom: spacing(2) },
  dayChip: { borderWidth: 1, borderColor: colors.brand, borderRadius: radius.sm, paddingHorizontal: 10, paddingVertical: 6, backgroundColor: colors.white, alignItems: 'center' },
  dayOn: { backgroundColor: colors.brand },
  dayFull: { opacity: 0.45 },
  dayText: { color: colors.brand, fontWeight: '600', fontSize: fs(12) },
  dayLeft: { color: colors.textDim, fontSize: fs(11) },
  onBrand: { color: colors.onBrand },
}));
