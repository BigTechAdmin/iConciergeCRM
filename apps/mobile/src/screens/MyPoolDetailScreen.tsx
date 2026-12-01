import React, { useCallback, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, spacing, type, makeStyles, fs } from '../theme';
import { Screen } from '../components/Screen';
import { Banner, Button, Card, Explainer, Lede, Loading, SectionTitle, StatusPill } from '../components/ui';
import { portal } from '../api/portal';
import { shortDate } from '../util/format';
import type { ResidentPoolDetail } from '../api/types';
import type { AppScreenProps } from '../navigation/types';

/**
 * One pool, with everything the council found and nothing the owner cannot act
 * on.
 *
 * ---- THE SHAPE OF THIS SCREEN ---------------------------------------------
 * Certificate first, then what is still to be put right, then the inspections.
 * That is the order of the questions an owner arrives with, and the middle one
 * is the only one that asks anything of them.
 *
 * ---- EACH MATTER CARRIES BOTH HALVES -------------------------------------
 * What does not comply AND what has to be done about it. An owner handed only
 * the first cannot act on it, and a council that sent only the first has given
 * a direction nobody can comply with. They are shown together, in the words the
 * notice used, because those are the words the next inspection will check.
 *
 * ---- AND THERE IS NO BUTTON THAT SAYS IT IS FIXED -------------------------
 * Only an inspection makes a pool compliant. The screen says, in the owner's
 * own interest, to tell the council when the work is done so that the pool can
 * be looked at again: a pool whose barrier was fixed and never re-inspected is
 * a pool with no certificate, and the owner finds that out at the worst moment,
 * which is the week they try to sell.
 *
 * ---- WHAT IS DELIBERATELY NOT HERE ---------------------------------------
 * THE OFFICER'S NAME. A private certifier IS named: the owner engaged them.
 * THE COUNCIL'S GROUNDS FOR THE EXEMPTION and who granted it.
 * THE COUNCIL'S INTERNAL FILE NOTE.
 * AND NO PROVISION, PENALTY OR THRESHOLD. The council is entitled to make a
 * statement about what the law requires; this product is not, and the published
 * sources it was built against disagree with each other.
 */

const KIND: Record<string, string> = {
  in_ground: 'In-ground pool',
  above_ground: 'Above-ground pool',
  indoor: 'Indoor pool',
  spa_pool: 'Spa pool',
  swim_spa: 'Swim spa',
  portable: 'Portable pool',
  other: 'Swimming pool',
};
const REASON: Record<string, string> = {
  program: 'The council’s inspection programme',
  pre_sale: 'Before a sale',
  pre_lease: 'Before a lease',
  complaint: 'After a complaint',
  re_inspection: 'Re-inspection',
  request: 'At your request',
  follow_up: 'Follow-up visit',
};
const OUTCOME: Record<string, string> = {
  complied: 'The barrier complied',
  not_complied: 'The barrier did not comply',
  could_not_inspect: 'The inspection could not be carried out',
};

export function MyPoolDetailScreen({ route, navigation }: AppScreenProps<'MyPoolDetail'>) {
  const styles = useStyles();
  const { id } = route.params;
  const [d, setD] = useState<ResidentPoolDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try { setError(null); setD(await portal.myPoolDetail(id)); }
    catch (e: any) { setError(e?.message || 'Could not load this pool.'); }
  }, [id]);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  if (!d) {
    return (
      <Screen title="My pool" scroll={false}>
        {/* The live region is on the screen BEFORE it has anything to say, so
            assistive technology was already watching when the load failed. */}
        <Banner kind="error">{error}</Banner>
        {!error && <Loading label="Loading…" />}
      </Screen>
    );
  }

  const current = !!d.certificate?.current;
  const latest = d.inspections[0] || null;

  return (
    <Screen title={d.poolNumber} refreshing={refreshing}
      onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }}>
      <Banner kind="error">{error}</Banner>
      {/* 16 November: ask for a barrier inspection from the pool itself. */}
      {d.status === 'active' && <Button title="Book a barrier inspection" variant="ghost" onPress={() => navigation.navigate('ResidentApply', { kind: 'pool_inspection', poolId: route.params.id })} />}

      <Card>
        <View style={styles.head}>
          <Text style={styles.name}>{d.address || d.poolNumber}</Text>
          <StatusPill label={current ? 'Certificate current' : d.exempt ? 'Exempt' : 'No current certificate'}
            color={current ? colors.success : d.exempt ? colors.textDim : colors.danger} />
        </View>
        <Text style={styles.meta}>{d.poolNumber} · {KIND[d.poolKind] || 'Swimming pool'}</Text>
        <View style={styles.rule} />
        {d.certificate ? (
          <>
            <Row label="Certificate" value={d.certificate.number} />
            <Row label={d.certificate.current ? 'Current until' : 'Ran out on'}
              value={shortDate(d.certificate.expiresOn)} bad={!d.certificate.current} />
            <Row label="Issued by"
              value={d.certificate.issuedBy === 'certifier'
                ? `${d.certificate.certifierName || 'a private certifier'}, a private certifier`
                : 'The council'} />
          </>
        ) : (
          <Row label="Certificate"
            value={d.exempt
              ? 'None. The council has recorded an exemption for this pool.'
              : 'The council has not issued one for this pool.'}
            bad={!d.exempt} />
        )}
        <Row label="Next due"
          value={d.exempt
            ? d.exemptionReviewOn ? `The exemption is reviewed ${shortDate(d.exemptionReviewOn)}` : 'Under exemption'
            : d.nextDueOn ? shortDate(d.nextDueOn) : 'The council does not inspect this pool on a cycle'} />
        {d.barrierDetail && <Row label="The barrier" value={d.barrierDetail} />}
      </Card>

      {/* REGISTRATION, SAID IN ITS OWN BOX. It is a different duty from the
          certificate and the two are confused at the counter every week. These
          notices are CALLOUTS rather than Banners: a Banner is the screen's live
          region and has to exist before it has anything to say, and a standing
          notice about the record on screen is not an announcement. */}
      <View style={d.registered ? styles.calloutQuiet : styles.callout}>
        <Text style={styles.calloutBody}>{d.registrationNote}</Text>
      </View>

      {d.exempt && (
        <View style={styles.calloutQuiet}>
          <Text style={styles.calloutTitle}>The council has recorded an exemption for this pool</Text>
          <Text style={styles.calloutBody}>
            It is an exemption from the barrier requirements
            {d.exemptionReviewOn ? `, to be reviewed on ${shortDate(d.exemptionReviewOn)}` : ''}. An exemption is
            reviewed because the circumstances that made a barrier unreasonable can change. If you alter the pool or
            its surroundings, tell the council.
          </Text>
        </View>
      )}

      {d.openMatters > 0 && (
        <View style={styles.callout}>
          <Text style={styles.calloutTitle}>
            {d.openMatters === 1 ? 'One thing has still to be put right' : `${d.openMatters} things have still to be put right`}
          </Text>
          <Text style={styles.calloutBody}>
            They are listed under the inspection below, each with what has to be done. When the work is finished, ring
            the council and ask for the pool to be looked at again: only an inspection can give the pool a
            certificate, and a barrier that was fixed and never re-inspected is still a pool with no certificate.
          </Text>
        </View>
      )}

      {d.certificate && !d.certificate.current && (
        <View style={styles.callout}>
          <Text style={styles.calloutTitle}>The certificate ran out on {shortDate(d.certificate.expiresOn)}</Text>
          <Text style={styles.calloutBody}>
            The pool is back on the council’s inspection programme. An expired certificate is not a basis for selling
            or leasing the property.
          </Text>
        </View>
      )}

      {d.councilWording
        ? <View style={styles.calloutQuiet}><Text style={styles.calloutBody}>{d.councilWording}</Text></View>
        : null}

      <Explainer summary="What a certificate is, and what selling needs">
        <Text style={styles.body}>
          A certificate of compliance says that on the day it was issued the barrier around this pool complied. It
          runs for a set period
          {d.certificateMonths ? ` (${d.certificateMonths} months in this council)` : ''} and then the pool comes back
          onto the council’s programme.
        </Text>
        <Text style={styles.body}>
          A property with a pool cannot be sold or leased without a basis, and a current certificate is not the only
          one: a recent occupation certificate authorising the use of the pool can be another, and that document is in
          the building file rather than in this register. A council officer can tell you which of them applies to your
          property. This screen shows what the council’s pool register holds and it is not legal advice.
        </Text>
        <Text style={styles.body}>
          Registering the pool on the NSW Swimming Pool Register is a separate duty and it is yours. The council
          cannot issue a certificate of compliance for a pool that is not registered.
        </Text>
      </Explainer>

      <SectionTitle>Inspections</SectionTitle>
      {d.inspections.length === 0 && (
        <Card><Text style={styles.body}>The council has no inspection recorded for this pool.</Text></Card>
      )}
      {d.inspections.map((i) => (
        <Card key={i.id}>
          <View style={styles.head}>
            <Text style={styles.name}>{shortDate(i.inspectedOn)}</Text>
            <StatusPill label={OUTCOME[i.outcome] || i.outcome}
              color={i.outcome === 'complied' ? colors.success
                : i.outcome === 'not_complied' ? colors.danger : colors.textDim} />
          </View>
          <Text style={styles.meta}>
            {i.inspectionNumber} · {REASON[i.reason] || 'Inspection'}
            {i.certifierName ? ` · carried out by ${i.certifierName}, a private certifier` : ' · carried out by the council'}
          </Text>
          {i.significantRisk && (
            <View style={styles.callout}>
              <Text style={styles.calloutTitle}>This inspection identified a significant risk</Text>
              <Text style={styles.calloutBody}>
                A purchaser gets no grace period where that is recorded: the barrier has to be put right before the
                property changes hands.
              </Text>
            </View>
          )}
          {i.certificateNumber && (
            <>
              <View style={styles.rule} />
              <Row label="Certificate issued" value={`${i.certificateNumber} · to ${shortDate(i.certificateExpiresOn)}`} />
            </>
          )}
          {i.detail ? <Text style={styles.body}>{i.detail}</Text> : null}
          {i.matters.length > 0 && (
            <>
              <View style={styles.rule} />
              {i.matters.map((m, n) => (
                <View key={n} style={[styles.matter, m.isSignificant && styles.box]}>
                  <Text style={styles.matterArea}>
                    {m.area}
                    {m.isSignificant ? '  ·  significant' : ''}
                    {m.rectifiedOn ? `  ·  reported done ${shortDate(m.rectifiedOn)}` : ''}
                  </Text>
                  <Text style={styles.body}><Text style={styles.strong}>Does not comply: </Text>{m.whatDoesNotComply}</Text>
                  <Text style={styles.body}><Text style={styles.strong}>What has to be done: </Text>{m.stepsRequired}</Text>
                  {m.rectifyBy && !m.rectifiedOn
                    ? <Text style={styles.meta}>Asked for by {shortDate(m.rectifyBy)}</Text>
                    : null}
                </View>
              ))}
            </>
          )}
        </Card>
      ))}

      {latest && latest.outcome === 'could_not_inspect' && (
        <Lede>
          The last visit could not be carried out, which is not a finding against the pool: the officer could not get
          to the barrier. The pool stays on the programme, and ringing the council to arrange access is usually faster
          than waiting for the next visit.
        </Lede>
      )}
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
  strong: { fontWeight: '700' },
  rule: { height: 1, backgroundColor: colors.line, marginVertical: spacing(2), borderRadius: radius.sm },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', paddingVertical: 3 },
  rowLabel: { color: colors.textDim, fontSize: fs(13), flex: 1, paddingRight: spacing(3) },
  rowValue: { color: colors.text, fontSize: fs(13.5), textAlign: 'right', flexShrink: 1 },
  matter: {
    borderLeftWidth: 3, borderLeftColor: colors.warn, paddingLeft: spacing(2),
    marginTop: spacing(2),
  },
  matterArea: { color: colors.text, fontSize: fs(13.5), fontWeight: '700' },
  callout: { backgroundColor: colors.warnBg, borderRadius: radius.md, padding: spacing(3), marginBottom: spacing(2) },
  calloutQuiet: { backgroundColor: colors.bg, borderRadius: radius.md, padding: spacing(3), marginBottom: spacing(2) },
  calloutTitle: { ...(type.label as any), color: colors.text, fontWeight: '700', marginBottom: 4 },
  calloutBody: { color: colors.text, fontSize: fs(13.5), lineHeight: 20 },
  /* moved from inline styles (Styling R3) */
  box: { borderLeftColor: colors.danger },
  dangerBold: { color: colors.danger, fontWeight: '700' },
}));
