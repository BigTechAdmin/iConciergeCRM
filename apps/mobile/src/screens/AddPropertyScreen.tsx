import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '../components/icons';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, spacing, type, makeStyles, fs } from '../theme';
import { Screen } from '../components/Screen';
import { Banner, Button, Card, Field, Loading } from '../components/ui';
import { FieldLabel } from '../components/inputs';
import { portal, type RatesProof } from '../api/portal';
import { RatesProofFields, RelationshipChoice, isRatesRelationship } from '../components/PropertyLinking';
import { prettyStatus, shortDate } from '../util/format';
import type { AppScreenProps } from '../navigation/types';

/**
 * Add a property. Since migration 0325 the resident links it THEMSELVES and can
 * use it straight away: bin days, zoning, requests and bookings. What waits is
 * the rates account, which opens only for an owner or managing agent who proves
 * the rates notice, and never for a renter. An address the register cannot place
 * still goes to the council as a request, as it always did.
 */
export function AddPropertyScreen({ navigation }: AppScreenProps<'AddProperty'>) {
  const styles = useStyles();
  const [claims, setClaims] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  /* Which box the message above is about, and the id it can be pointed at with.
   * The wording stays in the one banner; the field says it is the one at fault
   * and says where the reason is (WCAG 3.3.1 Error Identification, Level A).
   * A per-instance id, because React Navigation keeps the screen you came from
   * mounted underneath and a fixed one could appear twice in the document. */
  const [errorField, setErrorField] = useState<'address' | null>(null);
  const ERROR_ID = React.useId();
  const [f, setF] = useState<any>({ relationship: null });
  const [ratesProof, setRatesProof] = useState<RatesProof>('assessment_and_notice');
  const [errorRel, setErrorRel] = useState(false);

  // Live "start typing an address" dropdown, matched against the council's
  // street + property register. Debounced so we're not firing a search on
  // every keystroke, and dropped once the resident picks a suggestion or the
  // text no longer looks like the one that produced it.
  const [addrSuggestions, setAddrSuggestions] = useState<string[]>([]);
  const [addrLoading, setAddrLoading] = useState(false);
  const [addrPicked, setAddrPicked] = useState<string | null>(null);
  const addrDebounce = useRef<ReturnType<typeof setTimeout> | null>(null);
  const addrReqId = useRef(0);

  const load = useCallback(async () => {
    try {
      const [cs, cfg] = await Promise.all([portal.propertyClaims(), portal.propertyLinks().catch(() => null)]);
      // Only the requests still with the council. A closed one ("you linked it
      // yourself") is history, and listing it here is how the same address came
      // to be shown twice.
      setClaims((cs || []).filter((c: any) => c.status === 'pending' || c.status === 'rejected'));
      if (cfg?.ratesProof) setRatesProof(cfg.ratesProof);
    }
    catch (e: any) { setMsg({ kind: 'error', text: e?.message || 'Could not load your requests.' }); }
    finally { setLoading(false); }
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  const set = (patch: any) => setF((s: any) => ({ ...s, ...patch }));

  useEffect(() => {
    const q = String(f.addressText || '').trim();
    if (addrDebounce.current) clearTimeout(addrDebounce.current);
    if (addrPicked && q.toLowerCase() === addrPicked.toLowerCase()) { setAddrSuggestions([]); return; }
    if (q.length < 3) { setAddrSuggestions([]); setAddrLoading(false); return; }
    const myReq = ++addrReqId.current;
    setAddrLoading(true);
    addrDebounce.current = setTimeout(async () => {
      try {
        const res = await portal.addressSearch(q);
        if (myReq === addrReqId.current) setAddrSuggestions(Array.isArray(res) ? res : []);
      } catch { if (myReq === addrReqId.current) setAddrSuggestions([]); }
      finally { if (myReq === addrReqId.current) setAddrLoading(false); }
    }, 300);
    return () => { if (addrDebounce.current) clearTimeout(addrDebounce.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [f.addressText]);

  const pickAddress = (a: string) => { setAddrPicked(a); set({ addressText: a }); setAddrSuggestions([]); };

  const submit = async () => {
    setMsg(null);
    setErrorField(null);
    setErrorRel(false);
    if (!f.relationship) { setErrorRel(true); setMsg({ kind: 'error', text: 'Tell us how you are connected to the property.' }); return; }
    if (!f.addressText || !f.addressText.trim()) { setErrorField('address'); setMsg({ kind: 'error', text: 'Enter the address of the property.' }); return; }
    setBusy(true);
    try {
      const r = await portal.addProperty({
        addressText: f.addressText.trim(),
        relationship: f.relationship,
        assessmentNumber: isRatesRelationship(f.relationship) ? (f.assessmentNumber || undefined) : undefined,
        noticeAmount: isRatesRelationship(f.relationship) ? (f.noticeAmount || undefined) : undefined,
        note: f.note || undefined,
      });
      setF({ relationship: null });
      if (r.mode === 'linked') {
        const ratesLine = !isRatesRelationship(r.relationship)
          ? ' Rates are not shown to renters or occupiers.'
          : r.rates?.ok ? ' Your rates account is available too.'
            : r.rates?.message ? ` ${r.rates.message}`
              : ' To see and pay the rates, confirm your rates notice on My Properties.';
        setMsg({ kind: 'success', text: `${r.address} is now on your account and ready to use.${ratesLine}` });
        navigation.navigate('Properties');
      } else {
        setMsg({ kind: 'success', text: 'We could not match that address to the council’s property list, so it has been sent to the council to check. You’ll see it here until they do.' });
        load();
      }
    } catch (e: any) { setMsg({ kind: 'error', text: e?.message || 'Could not add the property.' }); }
    finally { setBusy(false); }
  };

  if (loading) return <Screen title="Add a Property" scroll={false}><Loading label="Loading…" /></Screen>;

  return (
    <Screen footerNote={<Banner kind={msg?.kind || 'error'} nativeID={ERROR_ID}>{msg?.text}</Banner>} title="Add a Property"
      footer={<Button title={busy ? 'Adding…' : 'Add property'} busy={busy} onPress={submit} />}>

      <Banner kind="info">Pick your address from the list and you can use the property straight away. If you own it, you can also confirm your rates notice to see and pay the rates. Renters don’t see the rates for the property.</Banner>

      {claims.length > 0 && (
        <View style={styles.vspace3}>
          <Text style={styles.head}>WITH THE COUNCIL</Text>
          {claims.map((c) => (
            <Card key={c.id} style={styles.bottom2}>
              <View style={styles.rowBetweenCentred}>
                <Text style={styles.h3Ink} numberOfLines={2}>{c.addressText}</Text>
                {/* Was the raw column value, so a resident read "pending" in
                    lower case exactly as the database spells it. */}
                <Text style={[styles.status, statusStyle(c.status)]}>{prettyStatus(c.status)}</Text>
              </View>
              {!!c.reviewNote && <Text style={styles.dim}>{c.reviewNote}</Text>}
              {/* Was `String(createdAt).slice(0, 10)` — the first ten characters
                  of an ISO timestamp, so the screen said "Requested 2026-08-14".
                  shortDate is what every other date in the app goes through. */}
              <Text style={styles.dim}>Requested {shortDate(c.createdAt)}</Text>
            </Card>
          ))}
        </View>
      )}

      <Text style={styles.head}>ADD A PROPERTY</Text>
      <FieldLabel>How are you connected to it?</FieldLabel>
      {errorRel && <Text style={styles.relErr}>Choose one of these.</Text>}
      <RelationshipChoice value={f.relationship} onChange={(v) => { setErrorRel(false); set({ relationship: v }); }} />
      <Field label="Property address" required invalid={errorField === 'address'} describedBy={errorField === 'address' ? ERROR_ID : undefined} value={f.addressText || ''}
        onChangeText={(v) => { setAddrPicked(null); set({ addressText: v }); }}
        placeholder="e.g. 47 Kentucky Street, Armidale NSW 2350" />
      {addrLoading && <Text style={styles.addrHint}>Searching…</Text>}
      {!addrLoading && addrSuggestions.length > 0 && (
        <View style={styles.addrDropdown}>
          {addrSuggestions.map((a, i) => (
            <Pressable accessibilityRole="button" key={a} onPress={() => pickAddress(a)} style={[styles.addrRow, i === addrSuggestions.length - 1 && styles.pressRuled]}>
              <Ionicons name="location-outline" size={15} color={colors.brand} />
              <Text style={styles.addrRowText} numberOfLines={1}>{a}</Text>
            </Pressable>
          ))}
        </View>
      )}
      {isRatesRelationship(f.relationship) && ratesProof !== 'staff' && (
        <View style={styles.bottom2}>
          <Text style={styles.dim}>Optional now. With your rates notice to hand you can see and pay the rates straight away; otherwise do it later from My Properties.</Text>
          <View style={styles.spacer2} />
          <RatesProofFields ratesProof={ratesProof} assessmentNumber={f.assessmentNumber || ''} noticeAmount={f.noticeAmount || ''} onChange={(p) => set(p)} />
        </View>
      )}
      <Field label="Anything else the council should know?" value={f.note || ''} onChangeText={(v) => set({ note: v })} multiline numberOfLines={3} style={styles.fieldTall} />
    </Screen>
  );
}

function statusStyle(s: string) {
  if (s === 'approved') return { backgroundColor: colors.successBg, color: colors.success };
  if (s === 'rejected') return { backgroundColor: colors.dangerBg, color: colors.danger };
  return { backgroundColor: colors.warnBg, color: colors.warn };
}

const useStyles = makeStyles(() => ({
  relErr: { color: colors.danger, fontSize: fs(13), marginBottom: spacing(2) },
  head: { ...(type.label as any), color: colors.brand, letterSpacing: 0.6, marginBottom: spacing(2) },
  dim: { color: colors.textDim, fontSize: fs(13), marginTop: 4 },
  status: { fontSize: fs(11), fontWeight: '700', textTransform: 'uppercase', paddingHorizontal: 8, paddingVertical: 2, borderRadius: radius.pill, overflow: 'hidden' },
  addrHint: { color: colors.textDim, fontSize: fs(12), marginTop: -spacing(2.5), marginBottom: spacing(3) },
  addrDropdown: { marginTop: -spacing(2.5), marginBottom: spacing(3), borderWidth: 1, borderColor: colors.line, borderRadius: radius.sm, backgroundColor: colors.white, overflow: 'hidden' },
  addrRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 11, borderBottomWidth: 1, borderBottomColor: colors.line },
  addrRowText: { color: colors.text, fontSize: fs(14), flexShrink: 1 },
  /* moved from inline styles (Styling R3) */
  vspace3: { marginVertical: spacing(3) },
  bottom2: { marginBottom: spacing(2) },
  rowBetweenCentred: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  h3Ink: { ...type.h3, color: colors.text },
  pressRuled: { borderBottomWidth: 0 },
  spacer2: { height: spacing(2) },
  fieldTall: { minHeight: 76, textAlignVertical: 'top' } as any,
}));
