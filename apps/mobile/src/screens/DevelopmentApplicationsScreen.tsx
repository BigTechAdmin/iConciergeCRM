import React, { useCallback, useState } from 'react';
import { Linking, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '../components/icons';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, spacing, type, makeStyles, fs } from '../theme';
import { Screen } from '../components/Screen';
import { Banner, Button, Card, EmptyState, Loading, StatusPill } from '../components/ui';
import { FieldLabel } from '../components/inputs';
import { portal } from '../api/portal';
import { money } from '../util/format';
import type { DevelopmentApplicationRow, PlanningLodgement } from '../api/types';
import type { AppScreenProps } from '../navigation/types';

/**
 * DEVELOPMENT APPLICATIONS — the one screen in this app that deliberately does
 * not let a resident lodge anything.
 *
 * In NSW a development application, a complying development certificate and
 * everything beside them are lodged on the NSW PLANNING PORTAL, which is the
 * state's system and not the council's. A council app offering a second front
 * door would be offering a lodgement the state never receives, and the resident
 * would find that out weeks later when nothing had happened. So this screen says
 * where to lodge, takes them there, and then does the part the council actually
 * owns: where has it got to, what is it waiting on, and what do I owe.
 *
 * The lodgement card is FIRST and is not a footnote. Somebody arriving here to
 * apply has to meet that sentence before they go looking for a button that is
 * not there.
 *
 * "Track an application" exists because the state's payload names a person and
 * an address rather than a council customer record, so an application ingested
 * from the Planning Portal arrives attached to nobody. The server accepts the
 * claim only when the application is against a property this council's own
 * register says the resident currently holds, and it answers the same sentence
 * however it failed — so this screen shows what it is told and interprets
 * nothing.
 */
export function DevelopmentApplicationsScreen({ navigation }: AppScreenProps<'DevelopmentApplications'>) {
  const styles = useStyles();
  const [rows, setRows] = useState<DevelopmentApplicationRow[] | null>(null);
  const [lodge, setLodge] = useState<PlanningLodgement | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ref, setRef] = useState('');
  const [tracking, setTracking] = useState(false);
  const [trackMsg, setTrackMsg] = useState<string | null>(null);
  const [trackErr, setTrackErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setError(null);
      const [list, l] = await Promise.all([
        portal.developmentApplications(),
        // Its own failure, swallowed: the list must not fail to draw because the
        // council has not set a lodgement address.
        portal.planningLodgement().catch(() => null),
      ]);
      setRows(list); setLodge(l);
    } catch (e: any) {
      setError(e?.message || 'Could not load your applications.');
      setRows([]);
    }
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  const track = async () => {
    setTrackErr(null); setTrackMsg(null);
    const r = ref.trim();
    if (r.length < 3) { setTrackErr('Enter the application number or your Planning Portal reference.'); return; }
    setTracking(true);
    try {
      const res = await portal.trackDevelopmentApplication(r);
      setRef('');
      setTrackMsg(res.alreadyYours
        ? `${res.applicationNumber} is already on your account.`
        : `${res.applicationNumber} has been added to your applications.`);
      load();
    } catch (e: any) {
      setTrackErr(e?.message || 'We could not match that reference.');
    } finally { setTracking(false); }
  };

  if (!rows) return <Screen title="Development applications" scroll={false}><Loading label="Loading…" /></Screen>;

  return (
    <Screen title="Development applications">
      <Banner kind="error">{error}</Banner>

      {/* ---- WHERE TO LODGE, FIRST --------------------------------------- */}
      <Card>
        <Text style={styles.lodgeHead}>Lodging a new application</Text>
        <Text style={styles.lodgeBody}>
          {lodge?.note
            || 'Development applications and complying development certificates are lodged with the NSW Planning Portal, '
            + 'not with the council directly. Once it has been lodged there, the council receives it and you can follow it here.'}
        </Text>
        {!!lodge?.lodgementUrl && (
          <Pressable
            accessibilityRole="link"
            accessibilityLabel={`Open the ${lodge.lodgeWith || 'NSW Planning Portal'}`}
            onPress={() => Linking.openURL(lodge.lodgementUrl).catch(() => undefined)}
            style={styles.lodgeLink}
          >
            <Ionicons name="open-outline" size={16} color={colors.brand} />
            <Text style={styles.lodgeLinkText}>Open the {lodge.lodgeWith || 'NSW Planning Portal'}</Text>
          </Pressable>
        )}
      </Card>

      {/* ---- WHAT THE COUNCIL HOLDS FOR THEM ----------------------------- */}
      <Text style={styles.head}>YOUR APPLICATIONS</Text>
      {!rows.length && (
        <EmptyState
          icon={<Ionicons name="document-text-outline" size={26} color={colors.textDim} />}
          title="Nothing here yet"
          body="Applications appear here once the council has received them from the Planning Portal. If you have lodged one and it is not here, add it below."
        />
      )}
      {rows.map((a) => (
        <Pressable
          key={a.id}
          accessibilityRole="button"
          accessibilityLabel={`${a.typeName} ${a.applicationNumber}, ${a.statusName || 'lodged'}`}
          onPress={() => navigation.navigate('DevelopmentApplication', { id: a.id, reference: a.applicationNumber })}
          style={styles.item}
        >
          <View style={styles.itemTop}>
            <Text style={styles.itemRef}>{a.applicationNumber}</Text>
            <StatusPill label={a.determination ? titleCase(a.determination) : (a.statusName || 'Lodged')} />
          </View>
          <Text style={styles.itemType}>{a.typeName}</Text>
          {!!a.address && <Text style={styles.itemSub}>{a.address}</Text>}
          {!!a.description && <Text style={styles.itemSub} numberOfLines={2}>{a.description}</Text>}
          <View style={styles.itemFoot}>
            {a.yourRole !== 'applicant' && <Text style={styles.role}>You are recorded as the {a.yourRole}</Text>}
            {Number(a.feeOutstanding || 0) > 0 && (
              <Text style={styles.owing}>{money(Number(a.feeOutstanding))} to pay</Text>
            )}
          </View>
        </Pressable>
      ))}

      {/* ---- CONNECTING ONE LODGED ON THE PORTAL -------------------------- */}
      <Text style={styles.head}>ALREADY LODGED ONE?</Text>
      <Card>
        <Text style={styles.lodgeBody}>
          Enter the application number the council gave you, or the reference on your Planning Portal receipt.
          We can add it to your account when it is against a property you own.
        </Text>
        <View style={styles.spacer3} />
        <FieldLabel>Application or Planning Portal reference</FieldLabel>
        <TextInput
          accessibilityLabel="Application or Planning Portal reference"
          value={ref}
          onChangeText={setRef}
          autoCapitalize="characters"
          placeholder="DA-2026/0014 or PAN-123456"
          placeholderTextColor={colors.textDim}
          style={styles.input}
        />
        <View style={styles.spacer3} />
        <Button title={tracking ? 'Checking…' : 'Add to my applications'} busy={tracking} onPress={track} />
      </Card>
      {/* Both rendered unconditionally so they are live regions that exist
          before they have anything to say, which is the only way the answer is
          announced rather than silently appearing. */}
      <Banner kind="success">{trackMsg}</Banner>
      <Banner kind="error">{trackErr}</Banner>
    </Screen>
  );
}

const titleCase = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

const useStyles = makeStyles(() => ({
  head: { ...(type.label as any), color: colors.brand, letterSpacing: 0.6, marginTop: spacing(4), marginBottom: spacing(2) },
  lodgeHead: { ...(type.h3 as any), color: colors.text, marginBottom: spacing(2) },
  lodgeBody: { color: colors.textDim, fontSize: fs(13), lineHeight: 19 },
  lodgeLink: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: spacing(3), minHeight: 44 },
  lodgeLinkText: { color: colors.brand, fontSize: fs(14), fontWeight: '700' },
  item: {
    backgroundColor: colors.white, borderRadius: radius.md, borderWidth: 1, borderColor: colors.line,
    padding: spacing(3), marginBottom: spacing(2), minHeight: 44,
  },
  itemTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' },
  itemRef: { color: colors.text, fontSize: fs(14.5), fontWeight: '700' },
  itemType: { color: colors.text, fontSize: fs(13), marginTop: 3 },
  itemSub: { color: colors.textDim, fontSize: fs(12.5), marginTop: 2, lineHeight: 18 },
  itemFoot: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', marginTop: spacing(2) },
  role: { color: colors.textDim, fontSize: fs(12) },
  owing: { color: colors.text, fontSize: fs(12.5), fontWeight: '700' },
  input: {
    borderWidth: 1, borderColor: colors.line, borderRadius: radius.md,
    paddingHorizontal: 12, paddingVertical: 11, minHeight: 44, fontSize: fs(15), color: colors.text, backgroundColor: colors.white,
  },
  /* moved from inline styles (Styling R3) */
  spacer3: { height: spacing(3) },
}));
