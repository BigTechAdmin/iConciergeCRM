import React, { useEffect, useState } from 'react';
import { StyleSheet, Text } from 'react-native';
import { Ionicons } from '../components/icons';
import { colors, radius, spacing, makeStyles, fs } from '../theme';
import { Banner, Button, Card, EmptyState, Explainer, Field, Lede, Loading, SectionTitle } from '../components/ui';
import { CheckRow, FieldLabel, Select } from '../components/inputs';
import { DateField } from '../components/Calendar';
import { CardFields, CONCESSION_CARDS, cardProblem, describeCard, emptyCard, type CardDetails } from '../components/ConcessionCard';
import { Screen } from '../components/Screen';
import { portal } from '../api/portal';
import type { ParkingAreaAnswer, ParkingEligibility, ParkingType, PortalProperty, VisitorBookOption } from '../api/types';
import { money } from '../util/format';
import type { AppScreenProps } from '../navigation/types';
import { VerifyIdentity } from './ParkingPermitScreen';

/* =============================================================================
 * APPLY FOR A PARKING PERMIT.
 *
 * =============================================================================
 * THE ANSWER COMES BEFORE THE FORM, WHICH IS THE WHOLE POINT
 * =============================================================================
 * Every standalone parking permit product asks a resident to fill in a form,
 * upload a document, pay, and wait a fortnight to find out whether they were
 * ever eligible. This screen asks the council's own register FIRST and tells
 * the resident four things before they type anything else:
 *
 *   • whether their address is in a permit area at all, and which one;
 *   • how many permits their HOUSEHOLD may hold and how many it already has;
 *   • what this one would cost, at the right tier, because a council may charge
 *     more for a household's second permit than its first;
 *   • how their address will be proved — and in the commonest case that is "the
 *     council has already confirmed it from its own rates record", so nothing
 *     is uploaded and nobody waits.
 *
 * A REFUSAL IS AN ANSWER AND NOT A DOOR. Where the council's rules refuse this
 * address, the sentence the council wrote is shown. "Not eligible" on its own
 * is what produces the telephone call this screen exists to prevent.
 *
 * AN AMBIGUOUS ADDRESS IS ASKED ABOUT RATHER THAN GUESSED. A street that
 * belongs to two permit areas is a thing councils really have, and a resident
 * placed in the wrong one holds a permit valid where they do not park.
 * ===========================================================================*/

const PLATE_STATES = ['NSW', 'VIC', 'QLD', 'SA', 'WA', 'TAS', 'NT', 'ACT', 'OTHER'];

export function ApplyParkingScreen({ navigation }: AppScreenProps<'ApplyParking'>) {
  const styles = useStyles();
  const [types, setTypes] = useState<ParkingType[] | null>(null);
  const [properties, setProperties] = useState<PortalProperty[]>([]);
  const [propertyId, setPropertyId] = useState<string | null>(null);
  /* WHETHER THE ADDRESS IS IN A PERMIT AREA AT ALL, asked the moment the
     property is chosen (crm-2026-11-06a). The refusal used to wait until a
     permit type had been chosen too, because eligibility is worked out per
     type, so a resident outside every area still filled in the next part of
     the form before being told. */
  const [area, setArea] = useState<ParkingAreaAnswer | null>(null);
  useEffect(() => {
    setArea(null);
    if (!propertyId) return;
    let live = true;
    portal.parkingArea(propertyId).then((a) => { if (live) setArea(a); }).catch(() => { /* the per-type assessment still answers */ });
    return () => { live = false; };
  }, [propertyId]);
  const [typeId, setTypeId] = useState<string | null>(null);
  const [areaId, setAreaId] = useState<string | null>(null);

  // The three things a council may need to know, asked only where its own rules
  // say they matter. `offstreetSpaces` is a number and not a yes/no, because the
  // rule councils actually write is about how many.
  const [offstreet, setOffstreet] = useState('');
  const [leaseEnd, setLeaseEnd] = useState<string | null>(null);
  const [concession, setConcession] = useState(false);
  const [card, setCard] = useState<CardDetails>(emptyCard());

  const [plate, setPlate] = useState('');
  const [plateState, setPlateState] = useState('NSW');
  const [colour, setColour] = useState('');
  const [make, setMake] = useState('');
  const [model, setModel] = useState('');

  /* VISITOR PERMITS ARE BOUGHT BY THE BOOK, and the books are the prices the
     council publishes, commonly five days, ten days or twenty-five. A
     resident permit is priced by which of the household's permits it is; a
     book is priced by how many days are in it, and the two have nothing to do
     with each other. */
  const [books, setBooks] = useState<VisitorBookOption[]>([]);
  const [bookPasses, setBookPasses] = useState<string | null>(null);
  const [el, setEl] = useState<ParkingEligibility | null>(null);
  /* A successful identity check changes what the assessment below will say, so
     it bumps a nonce that re-runs it rather than leaving the screen showing the
     answer from before they proved anything. */
  const [idNonce, setIdNonce] = useState(0);
  const [note, setNote] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([portal.parkingTypes(), portal.properties()])
      .then(([t, p]) => {
        setTypes(t);
        setProperties(p);
        /* Chosen for them where there is only one, because a picker with one
           option is a question with one answer. */
        const mine = p.filter((x) => x.isCurrent);
        if (mine.length === 1) setPropertyId(mine[0].propertyId);
      })
      .catch((e: any) => { setTypes([]); setError(e?.message || 'Could not load the parking permits this council issues.'); });
  }, []);

  /* ---- THE PERMITS THIS ADDRESS COULD ACTUALLY HOLD ---------------------
     Re-read whenever the property changes, because a council can run more than
     one scheme and a resident should only ever be offered the one their own
     address is in. Before this, a council with two schemes had to put the
     suburb in the NAME of one of its permit types so the resident could tell
     two identical entries apart, which reads as a council that does not know
     which permit applies to you.

     A type that is no longer on offer is CLEARED rather than left selected:
     keeping it would mean the screen showed one permit and the server assessed
     another, and the resident would find out at the refusal. */
  useEffect(() => {
    if (!propertyId) return;
    let live = true;
    portal.parkingTypes(propertyId)
      .then((t) => {
        if (!live) return;
        setTypes(t);
        // With only one kind of permit on offer it is chosen for them, so the
        // address is checked the moment the property is picked.
        setTypeId((cur) => (cur && t.some((x) => x.permitTypeId === cur) ? cur : (t.length === 1 ? t[0].permitTypeId : null)));
      })
      .catch(() => { /* The whole catalogue is already loaded; narrowing is the improvement, not the feature. */ });
    return () => { live = false; };
  }, [propertyId]);

  const type = (types || []).find((t) => t.permitTypeId === typeId) || null;

  useEffect(() => {
    setBooks([]); setBookPasses(null);
    if (!typeId || type?.kind !== 'visitor') return;
    let live = true;
    portal.parkingBookOptions(typeId, concession)
      .then((b) => { if (live) { setBooks(b); if (b.length === 1) setBookPasses(String(b[0].passes)); } })
      .catch(() => { if (live) setBooks([]); });
    return () => { live = false; };
  }, [typeId, type?.kind, concession]);

  /* THE ASSESSMENT IS RE-RUN WHENEVER AN ANSWER THAT COULD CHANGE IT CHANGES,
     rather than behind a "Check" button. An eligibility answer that is one edit
     out of date is worse than none: the figure on screen would be the price of
     the application they are no longer making. */
  useEffect(() => {
    if (!propertyId || !typeId) { setEl(null); return; }
    let live = true;
    setChecking(true);
    portal.assessParking({
      propertyId, permitTypeId: typeId, areaId,
      offstreetSpaces: offstreet === '' ? null : Number(offstreet),
      leaseEndDate: leaseEnd, concession,
      plate: plate.trim() || null, plateState,
    })
      .then((r) => { if (live) { setEl(r); setError(null); } })
      .catch((e: any) => { if (live) { setEl(null); setError(e?.message || 'The council could not assess this address.'); } })
      .finally(() => { if (live) setChecking(false); });
    return () => { live = false; };
  }, [propertyId, typeId, areaId, offstreet, leaseEnd, concession, plateState, idNonce]);

  const apply = async () => {
    if (!propertyId || !typeId) { setError('Choose your property and the kind of permit.'); return; }
    // A concession is a lower fee the council checks, so the card comes with it.
    const cardBad = concession ? cardProblem(card, CONCESSION_CARDS) : null;
    if (cardBad) { setError(cardBad); return; }
    setBusy(true); setError(null);
    try {
      const r = await portal.applyForParking({
        propertyId, permitTypeId: typeId, areaId: el?.areaId || areaId,
        offstreetSpaces: offstreet === '' ? null : Number(offstreet),
        leaseEndDate: leaseEnd, concession,
        concessionBasis: concession ? describeCard(card, CONCESSION_CARDS) : null,
        plate: plate.trim() || null, plateState,
        make: make.trim() || null, model: model.trim() || null, colour: colour.trim() || null,
      });
      navigation.replace('ParkingPermit', { id: r.id, reference: r.permitNumber });
    } catch (e: any) { setError(e?.message || 'The application could not be lodged.'); }
    finally { setBusy(false); }
  };

  const mine = properties.filter((p) => p.isCurrent);

  if (types === null) {
    return <Screen title="Apply for a parking permit"><Loading label="Loading…" /></Screen>;
  }
  if (types.length === 0) {
    return (
      <Screen title="Apply for a parking permit">
        <Banner kind="error">{error}</Banner>
        <EmptyState
          icon={<Ionicons name="car-outline" size={44} color={colors.brandLight} />}
          title="This council does not issue parking permits online"
          body="There is nothing to apply for here at the moment."
        />
      </Screen>
    );
  }

  return (
    <Screen title="Apply for a parking permit">
      <Lede>
        The council checks its own records first. If the rates record or the property register already places you at
        the address, you will not be asked to upload anything.
      </Lede>
      <Banner kind="error">{error}</Banner>
      <Banner kind="success">{note}</Banner>

      {mine.length === 0 ? (
        <EmptyState
          icon={<Ionicons name="home-outline" size={44} color={colors.brandLight} />}
          title="Add your property first"
          body="A parking permit belongs to a household, so the council needs to know which property you are applying for before it can tell you anything useful."
        />
      ) : (
        <>
          <SectionTitle>Your property</SectionTitle>
          <FieldLabel required>Which property</FieldLabel>
          <Select
            title="Which property"
            value={propertyId}
            onChange={setPropertyId}
            options={mine.map((p) => ({ value: p.propertyId, label: p.address }))}
            placeholder="Choose your property…"
          />
          {area && !area.ambiguous && !(area.candidates || []).length && (
            <Card style={styles.answer}>
              <Text accessibilityRole="alert" style={styles.answerBad}>This address is not in a resident parking area.</Text>
              <Text style={styles.answerLine}>{area.reason || 'The council\'s parking areas do not include this address, so a resident or visitor parking permit cannot be issued for it. If you think that is wrong, contact the council before filling in the rest of this form.'}</Text>
            </Card>
          )}

          {/* ---- PROVING WHO THEY ARE, BEFORE THEY APPLY -----------------
              Offered here as well as on a lodged application, and here is the
              moment that matters. The assessment below reads a STANDING
              identity check when it works out how the address will be proved,
              so a tenant who verifies first is told "you are done" instead of
              "upload a lease and wait for an officer". Doing it afterwards
              works and saves them nothing.

              It draws nothing at all where the council has not set an identity
              arrangement up, which is every council until it buys one. */}
          {propertyId ? (
            <VerifyIdentity
              propertyId={propertyId}
              beforeApplying
              onDone={(m) => { setNote(m); setError(null); setIdNonce((n) => n + 1); }}
              onError={setError}
            />
          ) : null}

          <SectionTitle>The permit</SectionTitle>
          <FieldLabel required>What kind of permit</FieldLabel>
          <Select
            title="What kind of permit"
            value={typeId}
            onChange={(v) => { setTypeId(v); setAreaId(null); }}
            options={types.map((t) => ({ value: t.permitTypeId, label: t.name }))}
            placeholder="Choose a permit…"
          />
          {type?.description ? <Text style={styles.hint}>{type.description}</Text> : null}
          {/* THE ANSWER THAT ENDS THE APPLICATION COMES FIRST (the November
              testing list). An address outside every permit area used to be
              told so at the very bottom, after the resident had answered every
              question on the page. A refusal is now shown here, straight under
              the two choices that produce it. */}
          {el && !checking && !el.eligible && (
            <Card style={styles.answer}>
              <Text accessibilityRole="alert" style={styles.answerBad}>The council cannot issue this permit for that address.</Text>
              {(el.reasons || []).map((r, i) => <Text key={i} style={styles.answerLine}>{r}</Text>)}
              <Text style={styles.answerLine}>There is no need to fill in the rest of this form. If you think the address is wrong, contact the council.</Text>
            </Card>
          )}
          {type?.eligibilityText ? (
            <Explainer summary="What the council asks for this permit">
              <Text style={styles.body}>{type.eligibilityText}</Text>
            </Explainer>
          ) : null}

          {/* ---- THE AMBIGUOUS ADDRESS ------------------------------------
              Asked, not guessed. The server refuses an area the property is
              not actually in, so this is a real choice between real
              candidates rather than a list the resident can pick the easiest
              parking from. */}
          {el?.needsAreaChoice && (el.areaCandidates || []).length > 0 && (
            <>
              <Banner kind="info">
                {el.notices[0] || 'Your street is in more than one permit area, so the council needs you to say which one.'}
              </Banner>
              <FieldLabel required>Which permit area</FieldLabel>
              <Select
                title="Which permit area"
                value={areaId}
                onChange={setAreaId}
                options={el.areaCandidates.map((a) => ({
                  value: a.areaId,
                  label: a.signText ? `${a.name} — ${a.signText}` : a.name,
                }))}
                placeholder="Choose the area…"
              />
            </>
          )}

          {/* ---- WHAT THE COUNCIL'S RULES NEED TO KNOW ---------------------
              Each box is drawn only where this council's own rule for this
              area makes the answer matter. A form that asks everybody about
              their garage because three streets have a rule about garages is
              a form most people answer wrongly. */}
          {el && el.offstreetRule !== 'ignore' && (
            <>
              <Field
                label="How many off-street parking spaces does the property have"
                required={el.offstreetRule === 'refuse' || el.offstreetRule === 'reduce'}
                keyboardType="number-pad"
                value={offstreet}
                onChangeText={setOffstreet}
                placeholder="0"
              />
              <Text style={styles.hint}>
                {el.offstreetRule === 'refuse'
                  ? 'In this area a permit is issued only where the property has no off-street parking. A garage, a carport or a hardstand all count.'
                  : el.offstreetRule === 'reduce'
                    ? 'Your eligibility is reduced by each off-street parking space at your property. A garage, a carport or a hardstand all count.'
                    : 'The council records this with your application. It does not by itself refuse a permit.'}
              </Text>
            </>
          )}
          {el && el.minLeaseMonths != null && (
            <>
              <FieldLabel>When your lease runs to</FieldLabel>
              <DateField label="When your lease runs to" value={leaseEnd} onChange={setLeaseEnd} placeholder="Choose a date" />
              <Text style={styles.hint}>
                If you rent, the council needs your lease to have at least {el.minLeaseMonths} month
                {el.minLeaseMonths === 1 ? '' : 's'} left to run. Leave this blank if you own the property.
              </Text>
            </>
          )}
          <CheckRow label="I hold a pensioner or concession card" value={concession} onChange={setConcession} />
          {concession && (
            <>
              <Text style={styles.hint}>The council checks the card before the lower fee applies. Give the details as printed on it.</Text>
              <CardFields value={card} onChange={setCard} kinds={CONCESSION_CARDS} />
            </>
          )}

          {/* ---- HOW MANY DAYS, FOR A VISITOR PERMIT ---------------------
              Asked instead of the vehicle, because a book of visitor days is
              not issued against a car: the car is named on the DAY, when the
              visitor actually comes. That is the whole difference between
              this and a resident permit, and it is why the form asks a
              different question. */}
          {type?.kind === 'visitor' && books.length > 0 && (
            <>
              <SectionTitle>How many visitor days</SectionTitle>
              <FieldLabel required>Choose a book</FieldLabel>
              <Select
                title="How many visitor days"
                value={bookPasses}
                onChange={setBookPasses}
                options={books.map((b) => ({
                  value: String(b.passes),
                  label: `${b.passes} days — ${money(b.amount)}`,
                }))}
                placeholder="Choose how many…"
              />
              <Text style={styles.hint}>
                Each day covers one visitor&rsquo;s vehicle for one whole day in your parking area. You name the car
                when the visitor comes, not now, and there is nothing to display in a windscreen: a parking officer
                checking the registration sees the day you activated.
                {type.maxPassesPerYear ? ` Your property may use ${type.maxPassesPerYear} visitor days a year, however many books you buy.` : ''}
              </Text>
            </>
          )}

          {type?.needsVehicle && (
            <>
              <SectionTitle>The vehicle</SectionTitle>
              <Field
                label="Registration number"
                required
                value={plate}
                onChangeText={setPlate}
                maxLength={10}
                autoCapitalize="characters"
                autoCorrect={false}
                placeholder="ABC12D"
              />
              <Text style={styles.hint}>Spaces and dashes make no difference.</Text>
              <FieldLabel required>State it is registered in</FieldLabel>
              <Select
                title="State it is registered in"
                value={plateState}
                onChange={(v) => setPlateState(v || 'NSW')}
                options={PLATE_STATES.map((s) => ({ value: s, label: s }))}
              />
              <Field label="Colour" value={colour} onChangeText={setColour} placeholder="White" />
              <Field label="Make" value={make} onChangeText={setMake} placeholder="Toyota" />
              <Field label="Model" value={model} onChangeText={setModel} placeholder="Corolla" />
              <Text style={styles.hint}>
                The make, model and colour are what let a parking officer see that the permit belongs to the car it
                is on. You can change the vehicle yourself later without ringing the council.
              </Text>
            </>
          )}

          {/* ---- THE ANSWER ------------------------------------------------ */}
          {checking ? <Loading label="Checking the council's records…" /> : null}
          {el && !checking && (
            <Card style={styles.answer}>
              {el.eligible ? (
                <>
                  <Text style={styles.answerGood}>You can apply for this permit.</Text>
                  {el.areaName ? <Text style={styles.answerLine}>Area: {el.areaName}</Text> : null}
                  <Text style={styles.answerLine}>
                    This would be permit {el.householdSeq} for your household
                    {/* WHAT IS AVAILABLE AT THIS ADDRESS, not the area's cap. On a
                        scheme that takes one off for each off-street space the two
                        are different numbers, and the resident is owed the one that
                        applies to them, with the reduction said rather than implied. */}
                    {el.allowance != null && Number(el.offstreetReduction || 0) > 0
                      ? ` of ${el.allowance} available here (${el.maxPerHousehold} allowed, less ${el.offstreetReduction} for your off-street parking)`
                      : el.maxPerHousehold != null ? ` of ${el.maxPerHousehold} allowed` : ''}
                    {el.held > 0 ? `, and you already hold ${el.held}` : ''}.
                  </Text>
                  <Text style={styles.answerLine}>
                    {Number(el.fee.amount) > 0
                      ? `Fee: ${money(el.fee.amount)}${el.fee.label ? ` — ${el.fee.label}` : ''}`
                      : 'There is no fee for this permit.'}
                  </Text>
                  {el.verification ? (
                    <Text style={styles.answerProof}>{el.verification.residentText}</Text>
                  ) : null}
                  {(el.notices || []).map((n, i) => <Text key={i} style={styles.answerLine}>{n}</Text>)}
                </>
              ) : (
                <>
                  <Text style={styles.answerBad}>The council cannot issue this permit for that address.</Text>
                  {/* THE COUNCIL'S OWN SENTENCE, not a code and not "not
                      eligible". Every refusal in this module carries one. It is
                      also shown at the top, under the choices that produced it. */}
                  {(el.reasons || []).map((r, i) => <Text key={i} style={styles.answerLine}>{r}</Text>)}
                </>
              )}
            </Card>
          )}

          <Button
            title={busy ? 'Lodging…' : 'Apply for this permit'}
            onPress={apply}
            busy={busy}
            disabled={!el?.eligible || checking}
          />
          <Text style={styles.hint}>
            Nothing is charged here. The council confirms your address first, then tells you what there is to pay and
            issues the permit to this app.
          </Text>
        </>
      )}
    </Screen>
  );
}

const useStyles = makeStyles(() => ({
  hint: { color: colors.textDim, fontSize: fs(12.5), lineHeight: 18, marginBottom: spacing(3) },
  body: { color: colors.text, fontSize: fs(13.5), lineHeight: 20 },
  answer: { marginBottom: spacing(4), borderRadius: radius.md },
  answerGood: { fontSize: fs(15), fontWeight: '700', color: colors.brand, marginBottom: spacing(2) },
  answerBad: { fontSize: fs(15), fontWeight: '700', color: colors.danger, marginBottom: spacing(2) },
  answerLine: { fontSize: fs(13.5), lineHeight: 20, color: colors.text, marginBottom: spacing(1) },
  answerProof: { fontSize: fs(13.5), lineHeight: 20, color: colors.text, marginTop: spacing(2), fontWeight: '600' },
}));
