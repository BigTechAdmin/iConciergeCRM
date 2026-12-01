import React, { useCallback, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, spacing, type, makeStyles, fs } from '../theme';
import { Screen } from '../components/Screen';
import { Ionicons } from '../components/icons';
import { Banner, Button, Card, EmptyState, Field, Loading } from '../components/ui';
import { ContactCouncilButton } from '../components/ContactLink';
import { CheckRow, FieldLabel, Select } from '../components/inputs';
import { portal } from '../api/portal';
import { prettyStatus } from '../util/format';
import { money } from '../util/venue';
import { useAuth } from '../auth/AuthContext';
import type { AppScreenProps } from '../navigation/types';

const when = (v?: string | null) =>
  v ? new Date(v).toLocaleDateString('en-AU', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';

/** Statuses that mean the council has not finished looking at it yet. */
const OPEN_STATUSES = ['applied', 'under_review', 'deferred'];

/**
 * Hardship Application — a resident applies for rates relief on one of THEIR OWN
 * assessments. The application is submitted to council for review (never
 * auto-approved), scoped strictly to the signed-in resident's assessments.
 */
export function HardshipScreen({ navigation }: AppScreenProps<'Hardship'>) {
  const styles = useStyles();
  const { isModuleOn } = useAuth();
  const [assessments, setAssessments] = useState<any[]>([]);
  const [options, setOptions] = useState<{ reliefTypes: Array<{ code: string; label: string }>; causes: string[] }>({ reliefTypes: [], causes: [] });
  const [mine, setMine] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const [f, setF] = useState<any>({ reliefType: 'payment_plan', declarationSigned: false, privacyConsent: false });

  const load = useCallback(async () => {
    try {
      const [ass, opt, hs] = await Promise.all([
        portal.assessments().catch(() => []),
        portal.hardshipOptions().catch(() => ({ reliefTypes: [], causes: [] })),
        portal.hardship().catch(() => []),
      ]);
      setAssessments(ass || []);
      setOptions(opt);
      setMine(hs || []);
      if ((ass || []).length === 1) setF((s: any) => ({ ...s, assessmentId: ass[0].id }));
    } catch (e: any) { setMsg({ kind: 'error', text: e?.message || 'Could not load hardship details.' }); }
    finally { setLoading(false); }
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  const set = (patch: any) => setF((s: any) => ({ ...s, ...patch }));

  const submit = async () => {
    setMsg(null);
    if (!f.assessmentId) { setMsg({ kind: 'error', text: 'Choose which property this is about.' }); return; }
    if (!f.reason || !f.reason.trim()) { setMsg({ kind: 'error', text: 'Please describe your circumstances.' }); return; }
    if (!f.declarationSigned) { setMsg({ kind: 'error', text: 'Please confirm the declaration to submit.' }); return; }
    setBusy(true);
    try {
      await portal.lodgeHardship({
        assessmentId: f.assessmentId,
        hardshipCategory: f.hardshipCategory || undefined,
        reliefType: f.reliefType,
        reason: f.reason.trim(),
        contactPhone: f.contactPhone || undefined,
        declarationSigned: true,
        privacyConsent: f.privacyConsent === true,
      });
      setF({ reliefType: 'payment_plan', declarationSigned: false, privacyConsent: false });
      setMsg({ kind: 'success', text: 'Your hardship application has been submitted. The council will be in touch.' });
      load();
    } catch (e: any) { setMsg({ kind: 'error', text: e?.message || 'Could not submit your application.' }); }
    finally { setBusy(false); }
  };

  if (loading) return <Screen title="Hardship Application" scroll={false}><Loading label="Loading…" /></Screen>;

  const assessmentOpts = assessments.map((a) => ({ value: a.id, label: a.property || a.assessmentNumber }));
  const causeOpts = (options.causes || []).map((c) => ({ value: c, label: c }));
  // Assessments that already have an application the council has not finished
  // with. A second application on the same account is refused by the server, so
  // the form must not offer that account again — otherwise somebody who is already
  // waiting fills the whole thing in a second time to be told no.
  const openOn = new Set(mine.filter((h) => OPEN_STATUSES.includes(String(h.status))).map((h) => h.assessmentId).filter(Boolean));
  const availableOpts = assessmentOpts.filter((o) => !openOn.has(o.value));

  // No rates account linked: there is nothing to apply for relief ON, and the save
  // refuses. The form is replaced with the way forward rather than shown with a
  // Submit button that cannot work.
  if (assessments.length === 0) {
    return (
      <Screen title="Hardship Application">
        <Banner kind={msg?.kind || 'error'}>{msg?.text}</Banner>
        <EmptyState
          icon={<Ionicons name="heart-outline" size={44} color={colors.brandLight} />}
          title="No rates account linked yet"
          body={isModuleOn('properties')
            ? 'Rates relief is applied to a rates account, and we can’t see one linked to you. Add your property and the council will link your rates account — then you can apply here. If you need help now, please contact the council.'
            : 'Rates relief is applied to a rates account, and we can’t see one linked to you. Please contact the council — they can link your rates account, and they’d far rather hear from you now than later.'}
        />
        {/* Goes with My Properties. A council that has switched that module off
            has hidden the Add a Property screen, and this button was still
            offering it — so the message above names the other way in instead. */}
        {isModuleOn('properties') && (
          <Button title="Add a property" onPress={() => navigation.navigate('AddProperty')} style={styles.top3} />
        )}
        {/* Both wordings above end with "please contact the council", and on
            this screen of all of them that sentence has to lead somewhere: a
            resident reading it is in financial difficulty and has just been
            told the app cannot help them yet. */}
        <ContactCouncilButton />
      </Screen>
    );
  }

  return (
    <Screen footerNote={<Banner kind={msg?.kind || 'error'}>{msg?.text}</Banner>} title="Hardship Application"
      // Nothing left to apply for: every account already has an application with
      // the council. The list above says what is happening with each of them.
      footer={availableOpts.length > 0
        ? <Button title={busy ? 'Submitting…' : 'Submit application'} busy={busy} onPress={submit} />
        : undefined}>

      {mine.length > 0 && (
        <View style={styles.bottom4}>
          <Text style={styles.head}>YOUR APPLICATIONS</Text>
          {mine.map((h) => (
            <Card key={h.id} style={styles.bottom2}>
              <View style={styles.rowBetweenCentred}>
                <Text style={styles.h3Ink} numberOfLines={1}>{h.property || h.assessmentNumber}</Text>
                {/* Was `String(status).replace('_', ' ')`, which replaces only
                    the FIRST underscore — so `under_review` came out as "under
                    review" and anything longer, like `awaiting_further_info`,
                    reached the resident as "awaiting further_info". */}
                <Text style={[styles.status, statusStyle(h.status)]}>{prettyStatus(h.status)}</Text>
              </View>
              {!!h.reason && <Text style={styles.dim} numberOfLines={2}>{h.reason}</Text>}
              <Text style={styles.dim}>Applied {when(h.appliedDate)}</Text>

              {/* The council's answer, in full. It has always been returned and was
                  never shown, so a resident saw the word "declined" and had to ring
                  the council to be told the reason already on their file — and an
                  approval "on conditions" showed no conditions at all. */}
              {(h.status === 'approved' || h.status === 'declined') && (
                <View style={styles.decision}>
                  <Text style={styles.decisionHead}>
                    {h.status === 'approved' ? 'Approved' : 'Not approved'}
                    {h.decisionDate ? ` on ${when(h.decisionDate)}` : ''}
                  </Text>
                  {!!h.decisionReason && <Text style={styles.decisionBody}>{h.decisionReason}</Text>}
                  {h.status === 'approved' && h.amount != null && Number(h.amount) > 0 && (
                    <Text style={styles.decisionBody}>Relief applied to your account: {money(h.amount)}</Text>
                  )}
                  {!!h.conditions && (
                    <Text style={styles.decisionBody}>
                      <Text style={styles.decisionLabel}>Conditions: </Text>{h.conditions}
                    </Text>
                  )}
                  {!!h.reviewDate && <Text style={styles.decisionBody}>The council will review this on {when(h.reviewDate)}.</Text>}
                  {h.status === 'declined' && (
                    <Text style={styles.decisionBody}>
                      Please contact the council if your circumstances change or you would like to discuss it.
                    </Text>
                  )}
                </View>
              )}
              {OPEN_STATUSES.includes(String(h.status)) && (
                <Text style={styles.pending}>With the council — we’ll let you know as soon as there is a decision.</Text>
              )}
            </Card>
          ))}
        </View>
      )}

      {availableOpts.length === 0 ? (
        <Banner kind="info">
          You already have an application with the council for every rates account on your name. We’ll be in touch
          about it — please contact the council if your circumstances have changed in the meantime.
        </Banner>
      ) : (
        <>
      <Text style={styles.head}>APPLY FOR RATES RELIEF</Text>

      <View style={styles.bottom4}>
        <FieldLabel required>Property / assessment</FieldLabel>
        <Select value={f.assessmentId ?? null} options={availableOpts} onChange={(v) => set({ assessmentId: v })} placeholder="Choose your property" />
      </View>
      <View style={styles.bottom4}>
        <FieldLabel>What has caused the hardship?</FieldLabel>
        <Select value={f.hardshipCategory ?? null} options={causeOpts} onChange={(v) => set({ hardshipCategory: v })} placeholder="Choose a cause" />
      </View>
      <View style={styles.bottom4}>
        <FieldLabel>What relief are you asking for?</FieldLabel>
        <Select value={f.reliefType ?? 'payment_plan'} options={options.reliefTypes.map((r) => ({ value: r.code, label: r.label }))} onChange={(v) => set({ reliefType: v || 'payment_plan' })} />
      </View>
      <Field label="Tell us about your circumstances" required value={f.reason || ''} onChangeText={(v) => set({ reason: v })} multiline numberOfLines={5} style={styles.fieldTall} placeholder="Describe your situation and what you're asking the council to consider." />
      <Field label="Best contact phone (optional)" value={f.contactPhone || ''} onChangeText={(v) => set({ contactPhone: v })} keyboardType="phone-pad" />

      <View style={styles.top2}>
        <CheckRow label="I consent to the council using this information to assess my application." value={!!f.privacyConsent} onChange={(v) => set({ privacyConsent: v })} />
        <CheckRow label="I declare the information I've given is true and complete." value={!!f.declarationSigned} onChange={(v) => set({ declarationSigned: v })} />
      </View>
        </>
      )}
    </Screen>
  );
}

function statusStyle(s: string) {
  if (s === 'approved') return { backgroundColor: colors.successBg, color: colors.success };
  if (s === 'declined') return { backgroundColor: colors.dangerBg, color: colors.danger };
  if (s === 'under_review') return { backgroundColor: colors.warnBg, color: colors.warn };
  return { backgroundColor: colors.brandDim, color: colors.brand };
}

const useStyles = makeStyles(() => ({
  head: { ...(type.label as any), color: colors.brand, letterSpacing: 0.6, marginBottom: spacing(2) },
  dim: { color: colors.textDim, fontSize: fs(13), marginTop: 4 },
  status: { fontSize: fs(11), fontWeight: '700', textTransform: 'uppercase', paddingHorizontal: 8, paddingVertical: 2, borderRadius: radius.pill, overflow: 'hidden' },
  pending: { color: colors.textDim, fontSize: fs(12.5), marginTop: 6, lineHeight: 17, fontStyle: 'italic' },
  // The decision is set apart from the application it answers, because it is the
  // part somebody opens this screen to read.
  decision: { marginTop: spacing(3), paddingTop: spacing(3), borderTopWidth: 1, borderTopColor: colors.line },
  decisionHead: { ...(type.label as any), color: colors.text },
  decisionBody: { color: colors.text, fontSize: fs(13), lineHeight: 19, marginTop: 5 },
  decisionLabel: { fontWeight: '700' },
  /* moved from inline styles (Styling R3) */
  top3: { marginTop: spacing(3) },
  bottom4: { marginBottom: spacing(4) },
  bottom2: { marginBottom: spacing(2) },
  rowBetweenCentred: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  h3Ink: { ...type.h3, color: colors.text },
  fieldTall: { minHeight: 110, textAlignVertical: 'top' } as any,
  top2: { marginTop: spacing(2) },
}));
