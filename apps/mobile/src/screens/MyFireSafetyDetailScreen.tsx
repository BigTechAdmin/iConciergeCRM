import React, { useCallback, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, spacing, type, makeStyles, fs } from '../theme';
import { Screen } from '../components/Screen';
import { DateField } from '../components/Calendar';
import { Banner, Button, Card, Explainer, Field, Loading, SectionTitle, StatusPill } from '../components/ui';
import { CheckRow, Select, FieldLabel } from '../components/inputs';
import { portal } from '../api/portal';
import { shortDate } from '../util/format';
import type { ResidentFireBuildingDetail } from '../api/types';
import type { AppScreenProps } from '../navigation/types';
import { FireTimePanel } from './FireTimePanel';

/**
 * One building with a fire safety schedule.
 *
 * ---- THE SCHEDULE IS THE POINT OF THIS SCREEN -----------------------------
 * An owner engages a practitioner to assess the measures, and the commonest way
 * that goes wrong is that the practitioner assesses the wrong list. So the
 * schedule is shown in full, each measure with the standard it has to perform
 * to, in the words of the document that created it. An owner can hand this
 * straight to a practitioner.
 *
 * ---- WHY THE SIGNING RULE IS SAID BEFORE ANYTHING IS LODGED ---------------
 * The owner issues and signs the statement; an accredited practitioner carries
 * out the assessment. They are two different people, and a statement signed by
 * its own assessor is the commonest reason a council sends one back. By the time
 * that is discovered the assessment has been paid for, so the sentence belongs
 * at the top of the screen rather than in a rejection letter.
 *
 * ---- LODGING IS OFF UNLESS THE COUNCIL TURNED IT ON -----------------------
 * And where it is off the screen SAYS SO, with what to do instead. A button that
 * appears and then fails is worse than no button. Where it is on, what the app
 * records is that the statement ARRIVED: it is not accepted, and the due date
 * does not move until the council accepts it. The screen says that in those
 * words, because an owner who thought lodging was the end of it would stop.
 *
 * ---- WHAT IS DELIBERATELY NOT HERE ---------------------------------------
 * THE COUNCIL'S CHECKS against a lodged statement. They are an officer's
 * working list, and an owner shown them would be arguing with a machine. What is
 * shown is the reason the council sent a statement back, which is what the
 * council actually said.
 * AND NO PROVISION OR PENALTY. What the law requires is the council's statement
 * to make, not this product's.
 */

const KIND: Record<string, string> = {
  annual: 'Annual statement',
  supplementary: 'Supplementary statement',
};
const CAPACITIES = [
  { value: 'owner', label: 'The owner' },
  { value: 'agent', label: 'An agent for the owner' },
  { value: 'director', label: 'A director of the owner company' },
  { value: 'strata_committee', label: 'The strata committee' },
  { value: 'other', label: 'Somebody else' },
];

export function MyFireSafetyDetailScreen({ route }: AppScreenProps<'MyFireSafetyDetail'>) {
  const styles = useStyles();
  const { id } = route.params;
  const [d, setD] = useState<ResidentFireBuildingDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState<any>({ signedCapacity: 'owner' });

  const load = useCallback(async () => {
    try { setError(null); setD(await portal.myFireBuildingDetail(id)); }
    catch (e: any) { setError(e?.message || 'Could not load this building.'); }
  }, [id]);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  if (!d) {
    return (
      <Screen title="Fire safety" scroll={false}>
        {/* The live region is on the screen BEFORE it has anything to say, so
            assistive technology was already watching when the load failed. */}
        <Banner kind="error">{error}</Banner>
        {!error && <Loading label="Loading…" />}
      </Screen>
    );
  }

  const lastAccepted = d.statements.find((s) => s.kind === 'annual' && s.acceptedAt) || null;
  const lastReturned = d.statements.find((s) => s.returnedAt && !s.acceptedAt) || null;
  const waiting = d.statements.filter((s) => !s.acceptedAt && !s.returnedAt).length;

  async function lodge() {
    setBusy(true); setError(null);
    try {
      const r = await portal.lodgeFireStatement(id, {
        kind: 'annual',
        statementDate: f.statementDate,
        practitionerName: f.practitionerName,
        practitionerAccreditation: f.practitionerAccreditation,
        signedByName: f.signedByName,
        signedCapacity: f.signedCapacity,
        frnswCopyConfirmed: !!f.frnswCopyConfirmed,
        displayedConfirmed: !!f.displayedConfirmed,
        detail: f.detail,
      });
      setDone(r.note);
      setF({ signedCapacity: 'owner' });
      await load();
    } catch (e: any) {
      setError(e?.message || 'The statement could not be lodged.');
    } finally { setBusy(false); }
  }

  return (
    <Screen title={d.buildingNumber} refreshing={refreshing}
      onRefresh={async () => { setRefreshing(true); setDone(null); await load(); setRefreshing(false); }}>
      <Banner kind="error">{error}</Banner>
      <Banner kind="success">{done}</Banner>

      <Card>
        <View style={styles.head}>
          <Text style={styles.name}>{d.name}</Text>
          <StatusPill label={d.overdue ? 'Statement overdue' : lastAccepted ? 'Up to date' : 'None lodged yet'}
            color={d.overdue ? colors.danger : lastAccepted ? colors.success : colors.warn} />
        </View>
        <Text style={styles.meta}>
          {d.buildingNumber}
          {d.address ? ` · ${d.address}` : ''}
          {d.buildingClass ? ` · class ${d.buildingClass}` : ''}
        </Text>
        <View style={styles.rule} />
        <Row label="Next statement due"
          value={d.statementDueOn ? shortDate(d.statementDueOn) : 'The council holds no current schedule'}
          bad={d.overdue} />
        <Row label="Last one accepted"
          value={lastAccepted
            ? `${shortDate(lastAccepted.statementDate)}${lastAccepted.coversTo ? `, covering to ${shortDate(lastAccepted.coversTo)}` : ''}`
            : 'The council has not accepted a statement for this building'}
          bad={!lastAccepted} />
        {d.scheduleReference
          ? <Row label="Schedule" value={`${d.scheduleReference}${d.scheduleDated ? ` · dated ${shortDate(d.scheduleDated)}` : ''}`} />
          : null}
        {waiting > 0 && (
          <Row label="With the council" value={`${waiting} statement${waiting === 1 ? '' : 's'} waiting to be checked`} />
        )}
      </Card>

      {/* THESE ARE CALLOUTS RATHER THAN BANNERS. A Banner is this screen's live
          region and has to be on the screen before it has anything to say; a
          standing notice about the building in front of you is not an
          announcement, and wrapping one in a live region would have a screen
          reader read the record out as though it had just changed. */}
      {d.overdue && (
        <View style={styles.callout}>
          <Text style={styles.calloutTitle}>The annual fire safety statement is overdue</Text>
          <Text style={styles.calloutBody}>
            {d.councilWording
              || 'Engage an accredited practitioner to assess the measures listed below, then send the signed statement to the council.'}
          </Text>
        </View>
      )}

      {lastReturned && (
        <View style={styles.callout}>
          <Text style={styles.calloutTitle}>
            The council sent back the statement lodged on {shortDate(lastReturned.statementDate)}
          </Text>
          <Text style={styles.calloutBody}>
            {lastReturned.returnedReason || 'The council will have told you why.'}
          </Text>
          <Text style={styles.calloutBody}>
            The due date did not move while that was dealt with, so the next statement is still owed on the date
            above.
          </Text>
        </View>
      )}

      {/* THE SIGNING RULE, BEFORE ANYTHING ELSE IS DONE. */}
      <View style={styles.calloutQuiet}><Text style={styles.calloutBody}>{d.whatItNeeds}</Text></View>

      <Explainer summary="What an annual fire safety statement is">
        <Text style={styles.body}>
          Each measure on the schedule below has to be inspected and assessed by an accredited practitioner, who
          certifies that it can still perform to a standard no less than the one the schedule specifies. You then
          issue and sign the statement and give it to the council. A copy goes to Fire and Rescue NSW and a copy is
          displayed in the building. Both of those are your duty and the council records whether you have confirmed
          them; the app cannot do either for you.
        </Text>
        <Text style={styles.body}>
          A statement covers {d.statementMonths ? `${d.statementMonths} months` : 'a set period'}, counted from the
          date on the statement itself rather than from a date in the calendar, so lodging late does not leave the
          building permanently behind.
          {d.assessmentWindowDays
            ? ` The assessment has to have been carried out within ${d.assessmentWindowDays} days before the statement is dated, so an assessment from last year cannot be certified today.`
            : ''}
        </Text>
        {d.measures.some((m) => m.supplementaryMonths) && (
          <Text style={styles.body}>
            Some measures on this schedule are assessed more often than once a year. Those need supplementary
            statements as well as the annual one, each naming the measures it covers. The annual statement does not
            discharge them.
          </Text>
        )}
      </Explainer>

      <SectionTitle>The schedule</SectionTitle>
      {d.measures.length === 0 && (
        <Card>
          <Text style={styles.body}>
            The council has not recorded the measures on this building’s schedule, so it cannot tell you what a
            statement has to certify. Ask the council for the fire safety schedule before engaging a practitioner: an
            assessment of the wrong list is an assessment paid for twice.
          </Text>
        </Card>
      )}
      {d.measures.map((m) => (
        <Card key={m.id}>
          <Text style={styles.measure}>
            {m.measure}
            {m.supplementaryMonths ? `  ·  assessed every ${m.supplementaryMonths} months` : ''}
          </Text>
          <Text style={styles.body}>{m.standardOfPerformance}</Text>
        </Card>
      ))}

      <SectionTitle>Statements</SectionTitle>
      {d.statements.length === 0 && (
        <Card><Text style={styles.body}>The council has no statement recorded for this building.</Text></Card>
      )}
      {d.statements.map((s) => (
        <Card key={s.id}>
          <View style={styles.head}>
            <Text style={styles.name}>{shortDate(s.statementDate)}</Text>
            <StatusPill
              label={s.acceptedAt ? 'Accepted' : s.returnedAt ? 'Sent back' : 'With the council'}
              color={s.acceptedAt ? colors.success : s.returnedAt ? colors.danger : colors.textDim} />
          </View>
          <Text style={styles.meta}>
            {s.statementNumber} · {KIND[s.kind] || s.kind}
            {s.receivedAt ? ` · the council recorded it on ${shortDate(s.receivedAt)}` : ''}
          </Text>
          <View style={styles.rule} />
          <Row label="Assessed by"
            value={s.practitionerName
              ? `${s.practitionerName}${s.practitionerAccreditation ? ` · ${s.practitionerAccreditation}` : ''}`
              : 'Nobody was named on the statement'}
            bad={!s.practitionerName} />
          <Row label="Signed by" value={s.signedByName || 'Nobody signed it'} bad={!s.signedByName} />
          {s.acceptedAt && s.coversTo && <Row label="Covers to" value={shortDate(s.coversTo)} />}
          {s.returnedReason ? <Row label="Sent back because" value={s.returnedReason} bad /> : null}
          <Row label="Copy to Fire and Rescue NSW"
            value={s.frnswCopyConfirmed ? 'Confirmed' : 'Not confirmed'} bad={!s.frnswCopyConfirmed} />
          <Row label="Displayed in the building"
            value={s.displayedConfirmed ? 'Confirmed' : 'Not confirmed'} bad={!s.displayedConfirmed} />
        </Card>
      ))}

      {/* ---- LODGING, WHERE THE COUNCIL TAKES IT HERE ------------------------ */}
      {!d.canLodge && d.status === 'active' && (
        <View style={styles.calloutQuiet}>
          <Text style={styles.calloutBody}>
            This council does not take fire safety statements through the app. Send the signed statement to the
            council the way its letter asks, and keep the original: what matters is the signed document, not a form.
          </Text>
        </View>
      )}
      {d.canLodge && (
        <>
          <SectionTitle>Lodge this year’s statement</SectionTitle>
          <View style={styles.calloutQuiet}>
            <Text style={styles.calloutBody}>
              This records that your statement has arrived. It is not accepted yet, and the due date does not move
              until the council accepts it. Keep the signed original: the council may ask for it.
            </Text>
          </View>
          <Card>
            <FieldLabel>Date on the statement</FieldLabel>
            <DateField label="Date on the statement" value={f.statementDate || null} placeholder="DD/MM/YYYY" allowPast
              onChange={(t: string) => setF((s: any) => ({ ...s, statementDate: t }))} />
            <View style={styles.spacerPx16} />
            <Field label="The accredited practitioner who assessed the measures"
              value={f.practitionerName || ''}
              onChangeText={(t: string) => setF((s: any) => ({ ...s, practitionerName: t }))} />
            <Field label="Their accreditation number"
              value={f.practitionerAccreditation || ''}
              onChangeText={(t: string) => setF((s: any) => ({ ...s, practitionerAccreditation: t }))} />
            <Field label="Who signed the statement"
              value={f.signedByName || ''}
              onChangeText={(t: string) => setF((s: any) => ({ ...s, signedByName: t }))} />
            <Select label="In what capacity" title="In what capacity" value={f.signedCapacity}
              options={CAPACITIES}
              onChange={(v) => setF((s: any) => ({ ...s, signedCapacity: v }))} />
            <CheckRow label="A copy has gone to Fire and Rescue NSW"
              value={!!f.frnswCopyConfirmed}
              onChange={(v) => setF((s: any) => ({ ...s, frnswCopyConfirmed: v }))} />
            <CheckRow label="A copy is displayed in the building"
              value={!!f.displayedConfirmed}
              onChange={(v) => setF((s: any) => ({ ...s, displayedConfirmed: v }))} />
            <Field label="Anything the council should know" multiline
              value={f.detail || ''}
              onChangeText={(t: string) => setF((s: any) => ({ ...s, detail: t }))} />
            <Button title={busy ? 'Sending…' : 'Lodge the statement'} onPress={lodge} disabled={busy} />
          </Card>
        </>
      )}
      {/* 24: more time for the statement, or a stay of a penalty notice. */}
      <FireTimePanel buildingId={id} onChanged={load} />
    </Screen>
  );
}

function Row({ label, value, bad }: { label: string; value: any; bad?: boolean }) {
  const styles = useStyles();
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={[styles.rowValue, bad && styles.dangerBold]}>{value ?? '—'}</Text>
    </View>
  );
}

const useStyles = makeStyles(() => ({
  head: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: spacing(2) },
  name: { ...(type.h3 as any), color: colors.text, flexShrink: 1 },
  meta: { color: colors.textDim, fontSize: fs(12.5), lineHeight: 18, marginTop: 2 },
  body: { color: colors.text, fontSize: fs(13.5), lineHeight: 20, marginTop: spacing(1) },
  measure: { color: colors.text, fontSize: fs(14), fontWeight: '700' },
  rule: { height: 1, backgroundColor: colors.line, marginVertical: spacing(2), borderRadius: radius.sm },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', paddingVertical: 3 },
  rowLabel: { color: colors.textDim, fontSize: fs(13), flex: 1, paddingRight: spacing(3) },
  rowValue: { color: colors.text, fontSize: fs(13.5), textAlign: 'right', flexShrink: 1 },
  callout: { backgroundColor: colors.warnBg, borderRadius: radius.md, padding: spacing(3), marginBottom: spacing(2) },
  calloutQuiet: { backgroundColor: colors.bg, borderRadius: radius.md, padding: spacing(3), marginBottom: spacing(2) },
  calloutTitle: { ...(type.label as any), color: colors.text, fontWeight: '700', marginBottom: 4 },
  calloutBody: { color: colors.text, fontSize: fs(13.5), lineHeight: 20 },
  /* moved from inline styles (Styling R3) */
  spacerPx16: { height: 16 },
  dangerBold: { color: colors.danger, fontWeight: '700' },
}));
