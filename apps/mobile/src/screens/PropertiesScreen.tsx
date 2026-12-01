import React, { useCallback, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '../components/icons';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, shadow, spacing, tint, type, makeStyles, fs } from '../theme';
import { Banner, EmptyState, Loading } from '../components/ui';
import { PillButton, PillRow } from '../components/inputs';
import { Screen } from '../components/Screen';
import { NextCollections } from '../components/BinDays';
import { portal, type RatesProof } from '../api/portal';
import { ConfirmRatesCard, RELATIONSHIP_LABEL, RelationshipChoice, isRatesRelationship } from '../components/PropertyLinking';
import { PortalProperty } from '../api/types';
import { money } from '../util/format';
import { useAuth } from '../auth/AuthContext';
import type { AppScreenProps } from '../navigation/types';

export function PropertiesScreen({ navigation }: AppScreenProps<'Properties'>) {
  const styles = useStyles();
  const { isModuleOn } = useAuth();
  const [items, setItems] = useState<PortalProperty[] | null>(null);
  // Claims the resident has lodged and the council has not yet resolved. Without
  // them, somebody who asked for a property to be added came back to a screen that
  // said "No properties linked yet" and gave no sign their request existed — so
  // they lodged it again.
  const [claims, setClaims] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [ratesProof, setRatesProof] = useState<RatesProof>('assessment_and_notice');
  /* The property whose "how are you connected" is being changed, and the one a
     resident has tapped Remove on once (a second tap removes it). No dialog: a
     browser confirm() blocks the page, and this runs as a web app too. */
  const [changing, setChanging] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /* WHAT THE COUNCIL TAKES IN THE APP (build 26, 19 November: "nothing is
     sitting behind these buttons, how is a customer supposed to access these?").
     Certificates and map extracts, street numbering and nature strip help each
     open only once the council has set and confirmed their fee or rule, and
     until then the button led to a page saying the council does not take them.
     A button is now shown when the council takes that request in the app, or
     when the resident already has one to look at. */
  const [offers, setOffers] = useState<{ certificates: boolean; numbering: boolean; natureStrip: boolean }>({ certificates: false, numbering: false, natureStrip: false });

  const load = useCallback(async () => {
    try {
      setError(null);
      const [props, cs, cfg] = await Promise.all([
        portal.properties(),
        portal.propertyClaims().catch(() => [] as any[]),
        portal.propertyLinks().catch(() => null),
      ]);
      if (cfg?.ratesProof) setRatesProof(cfg.ratesProof);
      setItems(props);
      Promise.all([
        portal.myCertificateOrders().catch(() => null),
        portal.myNumberingRequests().catch(() => null),
        portal.myNatureStrip().catch(() => null),
      ]).then(([c, n, s]: any[]) => setOffers({
        certificates: !!c && ((c.types || []).length > 0 || !!c.mapExtract || (c.orders || []).length > 0),
        numbering: !!n && (!!n.open || (n.requests || []).length > 0),
        natureStrip: !!s && (!!s.offered || (s.requests || []).length > 0),
      }));
      setClaims((cs || []).filter((c: any) => c.status === 'pending'));
    } catch (e: any) {
      setError(e?.message || 'Could not load your properties.');
      setItems([]);
    }
  }, []);

  useFocusEffect(useCallback(() => { load(); }, [load]));
  const onRefresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };

  // The Pay screen opens on THIS property's account (build 26). The id only
  // picks among the signed-in ratepayer's own accounts, which the Pay screen
  // reads from the server; it is never trusted to say whose account it is.
  const payRates = (p: PortalProperty) => navigation.navigate('PayRates', { propertyId: p.propertyId });

  const changeRelationship = async (p: PortalProperty, rel: string) => {
    setNotice(null);
    try {
      await portal.changePropertyRelationship(p.propertyId, rel);
      setChanging(null);
      setNotice(`Updated. You are now linked to ${p.address} as ${RELATIONSHIP_LABEL[rel]?.toLowerCase() || rel}.`);
      load();
    } catch (e: any) { setError(e?.message || 'Could not change that.'); }
  };
  const remove = async (p: PortalProperty) => {
    if (removing !== p.propertyId) { setRemoving(p.propertyId); return; }
    setNotice(null);
    try {
      await portal.unlinkProperty(p.propertyId);
      setRemoving(null);
      setNotice(`${p.address} has been removed from your account.`);
      load();
    } catch (e: any) { setError(e?.message || 'Could not remove that property.'); }
  };

  return (
    <Screen title="My Properties" refreshing={refreshing} onRefresh={onRefresh}>
      <PillRow>
        <PillButton title="Add a Property" onPress={() => navigation.navigate('AddProperty')} />
        {/* 21b: certificates, map extracts and street numbering for these properties. */}
        {offers.certificates && <PillButton title="Certificates & maps" onPress={() => navigation.navigate('PropertyInfo')} />}
        {offers.numbering && <PillButton title="Street numbering" onPress={() => navigation.navigate('AddressRequests')} />}
        {/* 24: help to keep the nature strip mown. */}
        {offers.natureStrip && <PillButton title="Nature strip help" onPress={() => navigation.navigate('NatureStrip')} />}
      </PillRow>

      <Banner kind="error">{error}</Banner>
      <Banner kind="success">{notice}</Banner>

      {claims.map((c) => (
        <View key={c.id} style={styles.claim}>
          <Ionicons name="time-outline" size={18} color={colors.warn} />
          <View style={styles.fill}>
            <Text style={styles.claimTitle} numberOfLines={2}>{c.addressText}</Text>
            <Text style={styles.claimBody}>
              With the council to verify. It will appear here once they’ve confirmed you’re connected to it.
            </Text>
          </View>
        </View>
      ))}

      {items === null ? (
        <Loading label="Loading your properties…" />
      ) : items.length === 0 ? (
        <EmptyState
          icon={<Ionicons name="home-outline" size={44} color={colors.brandLight} />}
          title="No properties linked yet"
          body={claims.length > 0
            ? 'Your request is with the council. Once they’ve verified it, the property and its rates account will appear here.'
            : 'Add a property above. Pick your address from the list and you can use it straight away.'}
        />
      ) : (
        items.map((p) => (
          <View key={p.propertyId} style={styles.card}>
            <Pressable accessibilityRole="button" style={styles.top} onPress={() => navigation.navigate('PropertyDetail', { id: p.propertyId, address: p.address })}>
              <View style={styles.iconBox}>
                <Ionicons name="home" size={22} color={tint.blue.fg} />
              </View>
              <View style={styles.fill}>
                <Text style={styles.address} numberOfLines={2}>{p.address}</Text>
                {!!p.title && <Text style={styles.lotdp}>{p.title}</Text>}
              </View>
              <Ionicons name="chevron-forward" size={18} color={colors.textDim} />
            </Pressable>

            <View style={styles.divider} />

            {/* ============ WHICH BIN GOES OUT, AND WHEN ==================
                The question this app is opened for more than any other, and
                until the rounds existed the answer here was the word "Tuesday",
                read out of a free-text key on the property record, with no bin,
                no week and nothing said about Anzac Day.

                Where the council has set up its rounds, this is the real
                answer: the next collection for each bin, on the list rather
                than a tap deeper, because a resident with four properties
                should not have to open four screens on a Sunday night.

                Where it has NOT, the two free-text fields are still shown. An
                install that has not got to kerbside yet must not lose the one
                thing it already had - that would be a regression dressed up as
                a feature. */}
            {(p.nextCollections?.length ?? 0) > 0 ? (
              <>
                <NextCollections items={p.nextCollections} compact />
                <Pressable accessibilityRole="button"
                  accessibilityLabel={`See all bin days for ${p.address}`}
                  style={styles.binLink}
                  onPress={() => navigation.navigate('BinCalendar', { id: p.propertyId, address: p.address })}>
                  <Text style={styles.binLinkText}>See all my bin days</Text>
                  <Ionicons name="chevron-forward" size={15} color={colors.brand} />
                </Pressable>
              </>
            ) : (
              <>
                <KV label="Bin collection day" value={p.binCollectionDay} />
                <KV label="Collection zone" value={p.collectionZone} />
              </>
            )}
            <KV label="Zoning" value={p.zoning} />

            {/* The one number a ratepayer opens this screen to see. It has
                always been returned on every property and was only ever shown a
                tap deeper on the property detail — so the list that names all
                their properties said nothing about any of them, and the `money`
                helper sat imported and unused at the top of this file. It goes
                with the rates module for the same reason the Pay button below
                does, and "nothing owing" is worded as the good news it is
                rather than as a blank. */}
            {isModuleOn('rates') && p.ratesBalance != null && (
              <View style={styles.kv}>
                <Text style={styles.kvLabel}>Rates balance</Text>
                <Text style={[styles.kvValue, Number(p.ratesBalance) > 0 ? styles.kvOwing : styles.kvClear]} numberOfLines={1}>
                  {Number(p.ratesBalance) > 0 ? money(p.ratesBalance) : 'Paid up to date'}
                </Text>
              </View>
            )}

            {/* Hidden with the module: every rates endpoint is refused when the
                council has My Rates switched off, so this would be a button that
                opens an error message. */}
            {/* ONLY WHERE THIS RESIDENT HOLDS THE RATES ACCOUNT. The button used to
                be drawn on every property, so a renter was offered "Pay my rates"
                on their landlord's house and taken to a screen of the landlord's
                accounts. `ratesAccess` is the server's answer (0325). */}
            {isModuleOn('rates') && p.ratesAccess === true && (
              <Pressable accessibilityRole="button" style={({ pressed }) => [styles.payBtn, pressed && styles.pressed]} onPress={() => payRates(p)}>
                <Text style={styles.payText}>Pay my rates</Text>
              </Pressable>
            )}

            {/* An owner or agent who linked the property themselves and has not
                proved the rates notice yet. Everything above already works. */}
            {isModuleOn('rates') && p.linkSource === 'self' && !p.ratesAccess && isRatesRelationship(p.role) && (
              <ConfirmRatesCard propertyId={p.propertyId} status={p.ratesStatus} lockedUntil={p.ratesLockedUntil} ratesProof={ratesProof} onDone={load} />
            )}

            {p.linkSource === 'self' && (
              <View style={styles.linkRow}>
                <Text style={styles.linkText}>
                  Added by you as {RELATIONSHIP_LABEL[p.role]?.toLowerCase() || p.role}.
                  {!isRatesRelationship(p.role) && isModuleOn('rates') ? ' Rates are not shown to renters or occupiers.' : ''}
                </Text>
                <View style={styles.rowGap}>
                  <Pressable accessibilityRole="button" accessibilityLabel={`Change how you are connected to ${p.address}`} style={styles.linkBtn}
                    onPress={() => setChanging(changing === p.propertyId ? null : p.propertyId)}>
                    <Text style={styles.binLinkText}>{changing === p.propertyId ? 'Cancel' : 'Change'}</Text>
                  </Pressable>
                  <Pressable accessibilityRole="button" accessibilityLabel={removing === p.propertyId ? `Tap again to remove ${p.address}` : `Remove ${p.address} from my account`} style={styles.linkBtn}
                    onPress={() => remove(p)}>
                    <Text style={[styles.binLinkText, styles.danger]}>{removing === p.propertyId ? 'Tap again to remove' : 'Remove'}</Text>
                  </Pressable>
                </View>
                {changing === p.propertyId && (
                  <View style={styles.top2}>
                    <RelationshipChoice value={p.role === 'ratepayer' ? 'owner' : p.role} onChange={(v) => changeRelationship(p, v)} />
                  </View>
                )}
              </View>
            )}
          </View>
        ))
      )}
    </Screen>
  );
}

function KV({ label, value }: { label: string; value?: string | null }) {
  const styles = useStyles();
  if (!value) return null;
  return (
    <View style={styles.kv}>
      <Text style={styles.kvLabel}>{label}</Text>
      <Text style={styles.kvValue} numberOfLines={1}>{value}</Text>
    </View>
  );
}

const useStyles = makeStyles(() => ({
  claim: {
    flexDirection: 'row', alignItems: 'flex-start', gap: 10,
    backgroundColor: colors.warnBg, borderRadius: radius.md, padding: spacing(3), marginBottom: spacing(3),
  },
  claimTitle: { color: colors.text, fontSize: fs(14), fontWeight: '700' },
  claimBody: { color: colors.textDim, fontSize: fs(12.5), lineHeight: 18, marginTop: 3 },
  card: { backgroundColor: colors.card, borderRadius: radius.md, padding: spacing(4), ...shadow.card },
  top: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  iconBox: { width: 44, height: 44, borderRadius: 10, backgroundColor: tint.blue.bg, alignItems: 'center', justifyContent: 'center' },
  address: { ...type.h3, color: colors.text },
  lotdp: { color: colors.textDim, fontSize: fs(13), marginTop: 2 },
  divider: { height: 1, backgroundColor: colors.line, marginVertical: spacing(3) },
  kv: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 7, gap: 12 },
  kvLabel: { color: colors.textDim, fontSize: fs(14) },
  kvValue: { color: colors.text, fontSize: fs(14), fontWeight: '700', flexShrink: 1, textAlign: 'right' },
  kvOwing: { color: colors.brand },
  kvClear: { color: colors.success },
  /* 44 HIGH. This measured 356 by 32 in the shipped bundle — wide enough to hit
     by accident and short enough to miss on purpose, on the link a resident uses
     most often after the bin summary on Home. `alignSelf: flex-start` keeps the
     target the width of its own label rather than the whole card, so it does not
     swallow taps meant for the property row above it. */
  binLink: { flexDirection: 'row', alignItems: 'center', gap: 4, alignSelf: 'flex-start', minHeight: 44, paddingVertical: 10, paddingRight: 8 },
  binLinkText: { color: colors.brand, fontSize: fs(13.5), fontWeight: '700' },
  linkRow: { marginTop: spacing(3), borderTopWidth: 1, borderTopColor: colors.line, paddingTop: spacing(2) },
  linkText: { color: colors.textDim, fontSize: fs(12.5), lineHeight: 18 },
  linkBtn: { minHeight: 44, justifyContent: 'center' },
  payBtn: { backgroundColor: colors.brand, borderRadius: radius.md, paddingVertical: 15, alignItems: 'center', marginTop: spacing(3) },
  payText: { color: colors.onBrand, fontWeight: '700', fontSize: fs(16) },
  /* moved from inline styles (Styling R3) */
  fill: { flex: 1 },
  pressed: { opacity: 0.9 },
  rowGap: { flexDirection: 'row', gap: 16 },
  danger: { color: colors.danger },
  top2: { marginTop: spacing(2) },
}));
