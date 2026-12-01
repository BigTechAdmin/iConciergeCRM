import React, { useCallback, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '../components/icons';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, spacing, type, makeStyles, fs } from '../theme';
import { Screen } from '../components/Screen';
import { Banner, Button, Card, Loading, SectionTitle, StatusPill } from '../components/ui';
import { portal } from '../api/portal';
import { money, shortDate } from '../util/format';
import type { DevelopmentApplicationDetail, ResidentContributions } from '../api/types';
import type { AppScreenProps } from '../navigation/types';

/**
 * ONE APPLICATION: WHERE IT IS UP TO, AND WHY.
 *
 * A council's planning counter is rung about four things, in this order: where
 * has it got to, how long will it take, what are you waiting on, and what do I
 * owe. This screen answers all four and deliberately very little else.
 *
 * ---------------------------------------------------------------------------
 * THE CLOCK IS THE POINT
 *
 * A NSW development application has a statutory assessment period, and the days
 * STOP while the council is waiting on the applicant for more information. That
 * is the single most misunderstood thing about an application: a resident who
 * has been asked for a shadow diagram thinks the council is sitting on it, and
 * the council thinks the resident is. "Waiting on you" is the sentence that
 * stops that telephone call, so it is the loudest thing on the screen when it
 * is true.
 *
 * ---------------------------------------------------------------------------
 * WHAT IS NOT HERE, AND IT IS MOST OF THE FILE
 *
 * The council's record of an application carries other people's objections by
 * name, another agency's internal referral advice, the assessing officer's
 * identity and their inspection notes. None of that is the applicant's to read
 * in an app, and the server does not send it: the resident endpoint builds a new
 * object out of named columns rather than filtering the staff one, so a field
 * added to the register tomorrow cannot appear here by accident.
 *
 * Referrals are the one judgement call. An applicant IS entitled to know their
 * application is with the Rural Fire Service and whether that body has come
 * back, because it is the commonest reason an application sits — so the body and
 * whether it has answered are shown, and the answer is not.
 *
 * Conditions appear only once the application has been APPROVED. Before
 * determination they are an officer's working draft, and a draft condition read
 * as final is how somebody builds the wrong thing.
 */
export function DevelopmentApplicationScreen({ navigation, route }: AppScreenProps<'DevelopmentApplication'>) {
  const styles = useStyles();
  const { id, reference } = route.params;
  const [a, setA] = useState<DevelopmentApplicationDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [untracking, setUntracking] = useState(false);
  const [untrackErr, setUntrackErr] = useState<string | null>(null);
  /* THE CONTRIBUTION, loaded beside the application rather than as part of it.
     Its own call because it is its own question and because a council can
     switch the works schedule off, and because an applicant with no
     contribution should see nothing rather than an empty heading. */
  const [contrib, setContrib] = useState<ResidentContributions | null>(null);

  const load = useCallback(async () => {
    try { setError(null); setA(await portal.developmentApplication(id)); }
    catch (e: any) { setError(e?.message || 'Could not load this application.'); }
    /* Swallowed on purpose, and the only place in this screen that is. A
       council with contributions switched off, or an application with no levy,
       must not turn into an error banner over an application that loaded
       perfectly well. */
    try { setContrib(await portal.developmentApplicationContributions(id)); }
    catch { setContrib(null); }
  }, [id]);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  if (!a && !error) return <Screen title={reference || 'Application'} scroll={false}><Loading label="Loading…" /></Screen>;

  const owing = Number(a?.feeOutstanding || 0);
  const determined = !!a?.determination;

  return (
    <Screen
      title={a?.applicationNumber || reference || 'Application'}
      /* The Pay button is drawn only for the APPLICANT and the OWNER. Somebody
         following an application because it is on their land may read it and
         may not spend money on it — and a button that is refused when pressed
         is worse than no button, because it looks like a fault rather than a
         rule. The server refuses it either way. */
      footer={owing > 0 && a?.payableByYou
        ? <Button title={`Pay ${money(owing)}`} onPress={() => navigation.navigate('PayDevelopmentFee', { id, reference: a!.applicationNumber })} />
        : undefined}
    >
      <Banner kind="error">{error}</Banner>

      {!!a && (
        <>
          {/* ---- WHERE IT IS ------------------------------------------- */}
          <Card>
            <View style={styles.topRow}>
              <Text style={styles.type}>{a.typeName}</Text>
              <StatusPill label={determined ? titleCase(String(a.determination)) : (a.statusName || 'Lodged')} />
            </View>
            {!!a.address && <Text style={styles.sub}>{a.address}</Text>}
            {!!a.description && <Text style={styles.body}>{a.description}</Text>}
            <View style={styles.rule} />
            <Row label="Lodged" value={fmtDate(a.lodgedDate)} />
            {!!a.portalReference && <Row label="Planning Portal reference" value={a.portalReference} />}
            {a.yourRole !== 'applicant' && <Row label="You are recorded as" value={titleCase(a.yourRole)} />}
            {!!a.estimatedCost && <Row label="Estimated cost of works" value={money(Number(a.estimatedCost))} />}
          </Card>

          {/* ---- THE CLOCK --------------------------------------------- */}
          {!determined && (
            <>
              <Text style={styles.head}>HOW LONG IT HAS TAKEN</Text>
              <Card>
                <Row
                  label="Assessment days used"
                  value={a.statutoryDays > 0 ? `${a.assessmentDays} of ${a.statutoryDays}` : String(a.assessmentDays)}
                  strong
                />
                <Text style={styles.hint}>
                  {a.statutoryDays > 0
                    ? `A ${a.typeName} has a ${a.statutoryDays} day assessment period under the planning legislation. `
                    : ''}
                  Days do not count while the council is waiting on information from you.
                </Text>
                {a.waitingOnYou && (
                  <View style={styles.waiting}>
                    <Ionicons name="alert-circle" size={18} color={colors.danger} />
                    <Text style={styles.waitingText}>
                      The council is waiting on you. The clock is stopped until the information they asked for
                      arrives, so this is the one thing that will move your application along.
                    </Text>
                  </View>
                )}
                {!!a.notificationStart && (
                  <>
                    <View style={styles.rule} />
                    <Row label="On public notification" value={`${fmtDate(a.notificationStart)} to ${fmtDate(a.notificationEnd)}`} />
                  </>
                )}
              </Card>
            </>
          )}

          {/* ---- THE DECISION ------------------------------------------ */}
          {determined && (
            <>
              <Text style={styles.head}>THE DECISION</Text>
              <Card>
                <Row label="Outcome" value={titleCase(String(a.determination))} strong />
                <Row label="Determined" value={fmtDate(a.determinationDate)} />
                {!!a.consentDate && <Row label="Consent dated" value={fmtDate(a.consentDate)} />}
                {!!a.lapseDate && <Row label="Consent lapses" value={fmtDate(a.lapseDate)} />}
                {!!a.refusalReason && (
                  <>
                    <View style={styles.rule} />
                    <Text style={styles.body}>{a.refusalReason}</Text>
                  </>
                )}
              </Card>
            </>
          )}

          {/* ---- PROGRESS ---------------------------------------------- */}
          {!!a.history?.length && (
            <>
              <Text style={styles.head}>PROGRESS</Text>
              <Card>
                {a.history.map((h, i) => (
                  <View key={i} style={styles.step}>
                    <View style={[styles.dot, i === a.history.length - 1 && styles.dotNow]} />
                    <View style={styles.fill}>
                      <Text style={styles.stepName}>{h.statusName || '—'}</Text>
                      <Text style={styles.stepAt}>{fmtDate(h.at)}</Text>
                    </View>
                  </View>
                ))}
              </Card>
            </>
          )}

          {/* ---- REFERRALS: WHO HAS IT, NOT WHAT THEY SAID -------------- */}
          {!!a.referrals?.length && (
            <>
              <Text style={styles.head}>REFERRED TO</Text>
              <Card>
                {a.referrals.map((r, i) => (
                  <Row key={i} label={r.bodyName} value={r.responded ? 'Response received' : 'Awaiting response'} />
                ))}
                <Text style={styles.hint}>
                  Some applications have to be referred to another authority before the council can determine them.
                  What each one advised forms part of the council's assessment.
                </Text>
              </Card>
            </>
          )}

          {/* ---- CONDITIONS, ONCE APPROVED ------------------------------ */}
          {!!a.conditions?.length && (
            <>
              <Text style={styles.head}>CONDITIONS OF CONSENT</Text>
              <Card>
                {a.conditions.map((c, i) => (
                  <View key={i} style={i ? styles.condNext : undefined}>
                    <Text style={styles.condTitle}>
                      {[c.number, c.title].filter(Boolean).join('. ') || `Condition ${i + 1}`}
                    </Text>
                    <Text style={styles.body}>{c.text}</Text>
                  </View>
                ))}
              </Card>
            </>
          )}

          {/* ---- MONEY -------------------------------------------------- */}
          <Text style={styles.head}>FEES</Text>
          <Card>
            {!a.fees?.length && <Text style={styles.hint}>No fees have been raised on this application.</Text>}
            {(a.fees || []).map((f, i) => (
              <Row key={i} label={f.isPaid ? `${f.description} · paid` : f.description} value={money(Number(f.amount))} />
            ))}
            {owing > 0 && (
              <>
                <View style={styles.rule} />
                <Row label="To pay" value={money(owing)} strong />
              </>
            )}
            {/* WHY THERE IS NO PAY BUTTON, said rather than left to be noticed.
                Somebody following an application on their own land can see what
                is owed — it is a charge against their address — and cannot pay
                it, because a fee paid by the wrong person is a refund, a
                telephone call and an explanation. */}
            {owing > 0 && !a.payableByYou && (
              <Text style={styles.hint}>
                Only the applicant or the owner named on this application can pay its fees. You are following it
                because it is on a property you own.
              </Text>
            )}
          </Card>

          {/* ---- TAKING IT OFF THEIR OWN ACCOUNT ------------------------
              Somebody who claimed the wrong application, or who has sold the
              property, should not have to telephone the council to stop
              following it. It removes only the link the app itself made: one an
              officer recorded is the council's record of who it told what. */}
          {a.canUntrack && (
            <>
              <Text style={styles.head}>FOLLOWING THIS APPLICATION</Text>
              <Card>
                <Text style={styles.body}>
                  You added this to your account because it is on a property you own. Removing it stops it appearing
                  in your list. It changes nothing about the application itself.
                </Text>
                <View style={styles.spacer3} />
                <Banner kind="error">{untrackErr}</Banner>
                <Button
                  title={untracking ? 'Removing…' : 'Stop following this application'}
                  variant="ghost"
                  busy={untracking}
                  onPress={async () => {
                    setUntrackErr(null); setUntracking(true);
                    try { await portal.untrackDevelopmentApplication(id); navigation.goBack(); }
                    catch (e: any) { setUntrackErr(e?.message || 'It could not be removed.'); }
                    finally { setUntracking(false); }
                  }}
                />
              </Card>
            </>
          )}
        </>
      )}

      {/* ---- WHAT THE CONTRIBUTION PAID FOR ------------------------------
       *
       * A contribution is the largest single sum most people ever pay a
       * council, and the app used to show the amount and nothing else. The two
       * questions an applicant rings up with are the other two: why the figure
       * on the consent is not the figure payable today, and what the money is
       * for. Both are answered here. */}
      {contrib && (contrib.levies || []).length > 0 && (
        <>
          <SectionTitle>Developer contributions</SectionTitle>
          {contrib.councilWording ? (
            <View style={styles.calloutQuiet}><Text style={styles.calloutBody}>{contrib.councilWording}</Text></View>
          ) : null}
          {contrib.levies.map((l) => (
            <Card key={l.id}>
              <View style={styles.rowBetween}>
                <Text style={styles.contribAmount}>{money(l.amount)}</Text>
                <StatusPill
                  label={l.status === 'paid' ? 'paid' : l.status === 'waived' ? 'waived' : 'to pay'}
                  color={l.status === 'paid' ? colors.success : l.status === 'waived' ? colors.textDim : colors.text} />
              </View>
              <Text style={styles.contribMeta}>
                {l.planCode} · {l.planName}
                {l.leviedDate ? ` · levied ${shortDate(l.leviedDate)}` : ''}
              </Text>
              {l.description ? <Text style={styles.contribBody}>{l.description}</Text> : null}

              {/* THE INDEXATION, EXPLAINED. A bigger number than the consent
                  with nothing said about it reads as a mistake or as sharp
                  practice, and it is neither. */}
              {l.payable && Number(l.payable.payable) !== Number(l.payable.base) && (
                <View style={styles.calloutQuiet}>
                  <Text style={styles.calloutTitle}>{money(l.payable.payable)} payable today</Text>
                  <Text style={styles.calloutBody}>
                    A contribution that has not been paid is indexed from the date of the consent to the date it is
                    paid, so {money(l.payable.base)} on the consent is {money(l.payable.payable)} as at
                    {' '}{shortDate(l.payable.asAt)}. It is not a new charge: it is the same contribution in today&rsquo;s
                    money.
                  </Text>
                </View>
              )}

              {l.works.length > 0 && (
                <>
                  <View style={styles.rule} />
                  <Text style={styles.contribWorksHead}>What this plan is building</Text>
                  {l.works.slice(0, 12).map((w, n) => (
                    <View key={n} style={styles.workRow}>
                      <Text style={styles.workYear}>{w.year || '—'}</Text>
                      <View style={styles.fill}>
                        <Text style={styles.workName}>{w.description}</Text>
                        <Text style={styles.contribMeta}>
                          {w.category ? `${w.category} · ` : ''}
                          {w.status === 'completed' ? 'built' : w.status === 'commenced' || w.status === 'in_progress' ? 'under construction' : w.status === 'deferred' ? 'deferred' : 'programmed'}
                        </Text>
                      </View>
                    </View>
                  ))}
                  {l.works.length > 12 && (
                    <Text style={styles.contribMeta}>
                      and {l.works.length - 12} more in the plan.
                    </Text>
                  )}
                </>
              )}
            </Card>
          ))}
          <View style={styles.calloutQuiet}><Text style={styles.calloutBody}>{contrib.note}</Text></View>
        </>
      )}
    </Screen>
  );
}

const titleCase = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
const fmtDate = (v?: string | null) => {
  if (!v) return '—';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return String(v).slice(0, 10);
  return d.toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' });
};

function Row({ label, value, strong }: { label: string; value: any; strong?: boolean }) {
  const styles = useStyles();
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={[styles.rowValue, strong && styles.rowValueStrong]}>{value ?? '—'}</Text>
    </View>
  );
}

const useStyles = makeStyles(() => ({
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: spacing(2) },
  contribAmount: { ...(type.h3 as any), color: colors.text },
  contribMeta: { color: colors.textDim, fontSize: fs(12.5), lineHeight: 18, marginTop: 2 },
  contribBody: { color: colors.text, fontSize: fs(13.5), lineHeight: 20, marginTop: spacing(1) },
  contribWorksHead: { color: colors.text, fontSize: fs(13), fontWeight: '700', marginBottom: 2 },
  workRow: { flexDirection: 'row', gap: spacing(2), paddingVertical: 3 },
  workYear: { width: 64, color: colors.textDim, fontSize: fs(12.5) },
  workName: { color: colors.text, fontSize: fs(13.5), lineHeight: 19 },
  calloutQuiet: { backgroundColor: colors.bg, borderRadius: radius.md, padding: spacing(3), marginTop: spacing(2) },
  calloutTitle: { ...(type.label as any), color: colors.text, fontWeight: '700', marginBottom: 4 },
  calloutBody: { color: colors.text, fontSize: fs(13.5), lineHeight: 20 },

  head: { ...(type.label as any), color: colors.brand, letterSpacing: 0.6, marginTop: spacing(4), marginBottom: spacing(2) },
  topRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' },
  type: { ...(type.h3 as any), color: colors.text, flexShrink: 1 },
  sub: { color: colors.textDim, fontSize: fs(13), marginTop: 3 },
  body: { color: colors.text, fontSize: fs(13), lineHeight: 19, marginTop: spacing(2) },
  hint: { color: colors.textDim, fontSize: fs(12.5), lineHeight: 18, marginTop: 6 },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', paddingVertical: 5 },
  rowLabel: { color: colors.textDim, fontSize: fs(13), flex: 1, paddingRight: spacing(3) },
  rowValue: { color: colors.text, fontSize: fs(13.5), textAlign: 'right', flexShrink: 1 },
  rowValueStrong: { fontWeight: '700', fontSize: fs(15) },
  rule: { height: 1, backgroundColor: colors.line, marginVertical: spacing(2) },
  waiting: { flexDirection: 'row', gap: 8, alignItems: 'flex-start', backgroundColor: colors.bg, borderRadius: radius.md, padding: spacing(3), marginTop: spacing(3) },
  waitingText: { color: colors.text, fontSize: fs(13), lineHeight: 19, flex: 1 },
  step: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingVertical: 6 },
  dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.line, marginTop: 5 },
  dotNow: { backgroundColor: colors.brand },
  stepName: { color: colors.text, fontSize: fs(13.5), fontWeight: '600' },
  stepAt: { color: colors.textDim, fontSize: fs(12) },
  condTitle: { color: colors.text, fontSize: fs(13.5), fontWeight: '700' },
  condNext: { marginTop: spacing(3), borderTopWidth: 1, borderTopColor: colors.line, paddingTop: spacing(3) },
  /* moved from inline styles (Styling R3) */
  fill: { flex: 1 },
  spacer3: { height: spacing(3) },
}));
