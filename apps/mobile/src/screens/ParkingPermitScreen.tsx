import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, shadow, spacing, makeStyles, fs } from '../theme';
import { Banner, Button, Card, Explainer, Field, Loading, PrivacyNote, SectionTitle } from '../components/ui';
import { CheckRow, FieldLabel, Select } from '../components/inputs';
import { DateField } from '../components/Calendar';
import { Screen } from '../components/Screen';
import { portal } from '../api/portal';
import { pickDocument } from '../util/image';
import type { ParkingDocumentKind, ParkingIdentityOffer, ParkingReplacementQuote, ResidentParkingPermit, VisitorBalance } from '../api/types';
import { money } from '../util/format';
import type { AppScreenProps } from '../navigation/types';
import { parkingPill } from './ParkingPermitsScreen';

/* =============================================================================
 * THE DIGITAL PERMIT.
 *
 * =============================================================================
 * THERE IS NOTHING TO DISPLAY, AND THE SCREEN SAYS SO
 * =============================================================================
 * A windscreen permit is a thing that can be photocopied, photographed, lent,
 * lost and left at home. This one is a row: a parking officer types the
 * registration number and the system answers. So the screen's job is not to be
 * shown to anybody — it is to tell the resident what the council knows, what is
 * still outstanding, and to let them do the three things that otherwise mean a
 * telephone call:
 *
 *   • change the vehicle, which is a dated change and not an overwrite;
 *   • upload the document the council asked for, where it asked for one;
 *   • type in the code the council posted, where it posted one;
 *   • and for a visitor permit, activate a day for a particular car.
 *
 * THE CODE THAT VALIDATES THE PERMIT IS NOT ON THIS SCREEN, by design. The
 * display code is public — it goes on anything the council posts and a resident
 * reads it down the telephone — so a scheme where the number on the permit also
 * validated it could be defeated by a photograph of a windscreen. The two codes
 * are separate in the schema for that reason, and only one of them ever leaves
 * the server.
 * ===========================================================================*/

const PLATE_STATES = ['NSW', 'VIC', 'QLD', 'SA', 'WA', 'TAS', 'NT', 'ACT', 'OTHER'];

const d = (v?: string | null) => (v
  ? new Date(v.length === 10 ? `${v}T00:00:00` : v).toLocaleDateString('en-AU', { day: '2-digit', month: 'short', year: 'numeric' })
  : '—');

const today = () => new Date().toISOString().slice(0, 10);

export function ParkingPermitScreen({ navigation, route }: AppScreenProps<'ParkingPermit'>) {
  const styles = useStyles();
  const { id } = route.params;
  const [p, setP] = useState<ResidentParkingPermit | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try {
      setError(null);
      const all = await portal.parkingPermits();
      /* Read out of the resident's own list rather than from a detail route of
         its own. The list is already scoped to them on the server, so there is
         no second place for the scoping to be got wrong. */
      setP(all.find((x) => x.id === id) || null);
    } catch (e: any) { setError(e?.message || 'Could not load this permit.'); }
  }, [id]);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const onRefresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };

  if (!p) {
    return (
      <Screen title={route.params.reference || 'Parking permit'} refreshing={refreshing} onRefresh={onRefresh}>
        <Banner kind="error">{error}</Banner>
        {!error ? <Loading label="Loading your permit…" /> : null}
      </Screen>
    );
  }

  const pill = parkingPill(p);
  const current = (p.vehicles || []).filter((v) => !v.validTo);
  const past = (p.vehicles || []).filter((v) => v.validTo);
  const owing = Number(p.feeTotal || 0) - Number(p.paid || 0);
  const needsDocuments = p.verificationStatus === 'pending' && p.verificationMethod === 'document';
  const needsCode = p.verificationStatus === 'pending' && p.verificationMethod === 'posted_code';

  return (
    <Screen title={p.permitNumber} refreshing={refreshing} onRefresh={onRefresh}>
      <Banner kind="error">{error}</Banner>
      <Banner kind="success">{note}</Banner>

      {/* ---- THE PERMIT ---------------------------------------------------- */}
      <View style={styles.permit}>
        <View style={styles.permitHead}>
          <Text style={styles.permitType}>{p.typeName}</Text>
          <View style={[styles.pill, { backgroundColor: pill.bg }]}>
            <Text style={[styles.pillText, { color: pill.fg }]}>{pill.label}</Text>
          </View>
        </View>
        <Text style={styles.permitCode}>{p.displayCode}</Text>
        {current.length > 0 && (
          <Text style={styles.permitPlate}>
            {current.map((v) => v.plate).join('  ')}
          </Text>
        )}
        {p.areaName ? <Text style={styles.permitArea}>{p.areaName}</Text> : null}
        {p.signText ? <Text style={styles.permitSign}>The sign reads: {p.signText}</Text> : null}
        {/* NOT "— to —". A permit that has not been issued has not started,
            and the sentence says why that is the right state rather than
            leaving two dashes to read as missing data. */}
        <Text style={styles.permitDates}>
          {p.startDate && p.expiryDate ? `${d(p.startDate)} to ${d(p.expiryDate)}` : p.periodText}
        </Text>
        {/* SAID ON THE PERMIT ITSELF, because somebody looking at this screen is
            looking for a thing to print.

            TWO ANSWERS, because two schemes are real. Where the council holds
            the permit as a record and nothing else, which is this product's own
            position and the default for every type, there is genuinely nothing
            to print. Where the council also posts a permit for the windscreen,
            telling somebody holding one that there is nothing to print would be
            telling them their own council's permit does not exist. */}
        {p.issuesPhysical ? (
          <>
            <Text style={styles.permitNothing}>
              The council posts you a permit for the windscreen. You do not have to display this screen: a parking
              officer checks the registration number and sees this permit either way.
            </Text>
            {p.enforceable && p.checkCode ? (
              <Text style={styles.permitCheck}>
                Check number {p.checkCode}
                {Number(p.replacementSeq || 0) > 0 ? ` · printing ${p.replacementSeq}` : ''}
              </Text>
            ) : null}
          </>
        ) : (
          <Text style={styles.permitNothing}>
            There is nothing to print or display. A parking officer checks the registration number and sees this
            permit.
          </Text>
        )}
      </View>

      <Card>
        <Text style={styles.next}>{p.next}</Text>
        {p.address ? <Text style={styles.meta}>{p.address}</Text> : null}
        <Text style={styles.meta}>
          Permit {p.householdSeq} for this household{p.concession ? ' · concession price applied' : ''}
        </Text>
        {Number(p.feeTotal || 0) > 0 ? (
          <Text style={[styles.meta, owing > 0.005 && styles.metaDue]}>
            {owing > 0.005 ? `${money(owing)} of ${money(p.feeTotal)} still to pay` : `Fee ${money(p.feeTotal)} · paid`}
          </Text>
        ) : null}
        {p.suspendedReason ? <Text style={styles.suspended}>{p.suspendedReason}</Text> : null}
        {p.verificationRefusedReason ? <Text style={styles.suspended}>{p.verificationRefusedReason}</Text> : null}
        {/* THE BUTTON THAT WAS MISSING. The card said "$81.00 is to pay and the
            permit is issued once it is" and then offered no way to pay it,
            which is the one sentence in the app that it would be worse to show
            than to leave out. Paying BEFORE issue is the normal path here: the
            council issues the permit once the money is in, so this is how a
            resident finishes the job rather than waiting to be chased. */}
        {owing > 0.005 ? (
          <Button
            title={`Pay ${money(owing)} now`}
            onPress={() => navigation.navigate('PayPermit', { id: p.id, reference: p.permitNumber })}
          />
        ) : null}
      </Card>

      {/* ---- PROVING WHO THEY ARE ------------------------------------------
          Offered BEFORE the documents, deliberately, because where the council
          has bought the electoral-roll check it settles the address too and
          the resident is finished in thirty seconds instead of uploading a
          lease and waiting for an officer. */}
      {(needsDocuments || needsCode) && p.verificationId ? (
        <VerifyIdentity
          verificationId={p.verificationId}
          propertyId={p.propertyId || null}
          onDone={(m) => { setNote(m); setError(null); load(); }}
          onError={setError}
        />
      ) : null}

      {/* ---- PROVING THE ADDRESS ------------------------------------------- */}
      {needsDocuments && p.verificationId ? (
        <UploadDocuments
          verificationId={p.verificationId}
          onDone={(m) => { setNote(m); setError(null); load(); }}
          onError={setError}
        />
      ) : null}
      {needsCode && p.verificationId ? (
        <EnterPostedCode
          verificationId={p.verificationId}
          postedAt={p.codePostedAt}
          expiresAt={p.codeExpiresAt}
          address={p.address}
          onDone={(m) => { setNote(m); setError(null); load(); }}
          onError={setError}
        />
      ) : null}

      {/* ---- THE VEHICLE --------------------------------------------------- */}
      {p.needsVehicle ? (
        <>
          <SectionTitle>The vehicle</SectionTitle>
          {current.map((v) => (
            <Card key={`${v.plate}-${v.validFrom}`}>
              <Text style={styles.vehPlate}>{v.plate} <Text style={styles.vehState}>{v.plateState}</Text></Text>
              {[v.colour, v.make, v.model].filter(Boolean).length
                ? <Text style={styles.meta}>{[v.colour, v.make, v.model].filter(Boolean).join(' ')}</Text>
                : null}
              <Text style={styles.meta}>Covered from {d(v.validFrom)}</Text>
            </Card>
          ))}
          {past.length > 0 && (
            <Explainer summary="Vehicles this permit used to cover">
              {past.map((v) => (
                <Text key={`${v.plate}-${v.validFrom}`} style={styles.meta}>
                  {v.plate} · {d(v.validFrom)} to {d(v.validTo)}
                </Text>
              ))}
              <Text style={styles.hint}>
                A change is recorded rather than written over the old one, so the permit can still answer which car
                it covered on an earlier date. That is what matters if a parking ticket is ever disputed.
              </Text>
            </Explainer>
          )}
          {/* ---- CHANGEABLE WHILE IT IS BEING ASSESSED, TOO -------------
              This was offered only once the permit was issued, which is
              exactly backwards: the commonest moment to notice a wrong
              registration is while the application is still sitting with the
              council, and the resident had no way to fix it. Both windows are
              open now, and they mean different things — before issue it is a
              correction, after issue it is a dated change — which is what the
              dialog says. */}
          {p.enforceable || ['lodged', 'under_review', 'approved'].includes(p.status) ? (
            <ChangeVehicle
              permitId={p.id}
              issued={p.enforceable}
              onDone={(m) => { setNote(m); setError(null); load(); }}
              onError={setError}
            />
          ) : null}
        </>
      ) : null}

      {/* ---- TAKING IT BACK ------------------------------------------------
          Offered only while the council is still assessing. Once the permit is
          issued the server refuses it and says who to ask, because a holder
          who has paid may be owed money back and that is the council's call. */}
      {['lodged', 'under_review', 'approved'].includes(p.status) ? (
        <WithdrawApplication
          permitId={p.id}
          onDone={(m) => { setNote(m); setError(null); load(); }}
          onError={setError}
        />
      ) : null}

      {/* ---- THEY LOST THE PERMIT ------------------------------------------
          Only where there is something to lose: a council running the
          record-only scheme posts nothing, so the question does not arise and
          the button would be a button that only ever refuses. */}
      {p.issuesPhysical && p.enforceable && p.kind !== 'visitor' ? (
        <ReplacePermit
          permit={p}
          onDone={(m) => { setNote(m); setError(null); load(); }}
          onError={setError}
        />
      ) : null}

      {/* ---- VISITOR DAYS -------------------------------------------------- */}
      {p.kind === 'visitor' && p.enforceable ? (
        <VisitorDays
          permit={p}
          onDone={(m) => { setNote(m); setError(null); load(); }}
          onError={setError}
        />
      ) : null}
    </Screen>
  );
}

// ---- Proving who they are ----------------------------------------------------
/**
 * THE IDENTITY CHECK, from the resident's side.
 *
 * ============================================================================
 * WHY THIS IS WORTH A SCREEN
 * ============================================================================
 * The council can already prove an OWNER lives somewhere, instantly, from its
 * own rates record. It cannot do that for a TENANT, because a tenant is not on
 * the rates record — so every renter fell to "upload a lease and wait for an
 * officer", which is a fortnight and a person's afternoon.
 *
 * Where the council's identity provider can check the electoral roll, that
 * stops being true: enrolment is compulsory, the roll holds where somebody
 * lives, and confirming it takes seconds. The renter is finished before they
 * have found the lease.
 *
 * ============================================================================
 * WHAT IT ASKS FOR, AND WHAT THE COUNCIL KEEPS
 * ============================================================================
 * The screen is explicit about this because the reason people refuse an
 * identity check is not knowing: what is typed here is used to ask the
 * question and is NOT stored. The council keeps whether it matched, the
 * provider's reference, and the last four characters of the document. Not the
 * number, not the date of birth, not an image.
 */
export function VerifyIdentity({ verificationId, propertyId, beforeApplying, onDone, onError }: {
  /* OPTIONAL, because this is now offered in TWO places and they are not the
     same moment. On a lodged application it attaches the check to that
     application's verification. On the APPLY screen there is no application
     yet, and the check stands on its own: the assessment reads a standing
     identity check when it works out how the address will be proved, so
     verifying first is what turns "upload a lease and wait" into "you are
     done" before the resident has lodged anything. */
  verificationId?: string | null;
  propertyId: string | null;
  /** Changes the wording for the apply screen, where nothing has been lodged. */
  beforeApplying?: boolean;
  onDone: (message: string) => void;
  onError: (message: string) => void;
}) {
  const styles = useStyles();
  const [offer, setOffer] = useState<ParkingIdentityOffer | null>(null);
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<string | null>(null);
  const [givenName, setGivenName] = useState('');
  const [familyName, setFamilyName] = useState('');
  const [documentNumber, setDocumentNumber] = useState('');
  const [dob, setDob] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useFocusEffect(useCallback(() => {
    let live = true;
    portal.parkingIdentity()
      .then((o) => { if (live) { setOffer(o); if (o.documentKinds.length === 1) setKind(o.documentKinds[0].code); } })
      .catch(() => { if (live) setOffer(null); });
    return () => { live = false; };
  }, []));

  if (!offer?.available) return null;

  const chosen = offer.documentKinds.find((k) => k.code === kind) || null;

  const run = async () => {
    if (!kind) { onError('Choose which document you are using.'); return; }
    setBusy(true);
    try {
      const r = await portal.checkMyIdentity({
        documentKind: kind,
        documentNumber: documentNumber.trim() || undefined,
        givenName: givenName.trim() || undefined,
        familyName: familyName.trim() || undefined,
        dateOfBirth: dob || undefined,
        propertyId,
        verificationId: verificationId || null,
      });
      setOpen(false);
      setDocumentNumber('');
      onDone(r?.provesResidency
        ? 'Your identity is confirmed, and the check also confirmed you are enrolled to vote at this address. The council does not need a document from you.'
        : r?.status === 'verified'
          ? `Your identity is confirmed. The council still needs to see that you live at the property${beforeApplying ? ', which it will tell you how to do once you apply' : ''}.`
          : r?.detail || 'The check did not confirm your identity.');
    } catch (e: any) { onError(e?.message || 'The identity check could not be completed.'); }
    finally { setBusy(false); }
  };

  /* ALREADY DONE. Said rather than hidden, because a resident who verified
     last month and sees nothing assumes it did not work. */
  if (offer.current?.status === 'verified' && !open) {
    return (
      <>
        <SectionTitle>Who you are</SectionTitle>
        <Card>
          <Text style={styles.cardTitle}>Your identity is confirmed</Text>
          <Text style={styles.meta}>{offer.explain}</Text>
        </Card>
      </>
    );
  }

  if (!open) {
    return (
      <>
        <SectionTitle>Prove who you are, in about a minute</SectionTitle>
        <Card>
          <Text style={styles.hint}>{offer.explain}</Text>
          {beforeApplying && offer.provesAddress ? (
            <Text style={styles.hint}>
              Doing this before you apply is worth a minute: where the check confirms you are enrolled to vote at the
              property, the council has proved your address and will not ask you for a document at all.
            </Text>
          ) : null}
          <Button title="Verify my identity" onPress={() => setOpen(true)} />
        </Card>
      </>
    );
  }

  return (
    <>
      <SectionTitle>Prove who you are</SectionTitle>
      <Card>
        {offer.simulated ? (
          <Banner kind="info">
            This council has not finished setting up identity checks, so this one is simulated. Nothing is sent
            anywhere and nothing is proved: an officer will still read your documents.
          </Banner>
        ) : null}
        <FieldLabel required>Which document</FieldLabel>
        <Select
          title="Which document"
          value={kind}
          onChange={setKind}
          options={offer.documentKinds.map((k) => ({ value: k.code, label: k.name }))}
          placeholder="Choose…"
        />
        {chosen ? <Text style={styles.hint}>{chosen.hint}</Text> : null}

        <Field label="Given name" required value={givenName} onChangeText={setGivenName} autoCapitalize="words" />
        <Field label="Family name" required value={familyName} onChangeText={setFamilyName} autoCapitalize="words" />
        {kind && kind !== 'electoral_roll' ? (
          <Field
            label="Document number"
            value={documentNumber}
            onChangeText={setDocumentNumber}
            autoCapitalize="characters"
            autoCorrect={false}
          />
        ) : null}
        <FieldLabel>Date of birth</FieldLabel>
        <DateField label="Date of birth" value={dob} onChange={setDob} placeholder="Choose your date of birth" allowPast />

        {/* SAID BEFORE THE BUTTON, NOT UNDER IT. The reason people refuse a
            check like this is not knowing what is kept, and a privacy note
            below the control that performs the act is read by nobody. */}
        <PrivacyNote>
          What you type here is used to ask {offer.askedOf || 'the checking service'} the question and is not kept by the council. What the
          council keeps is whether it matched, the provider&rsquo;s reference number, and the last four characters of
          the document. Not the full number, not your date of birth, and no image.
        </PrivacyNote>
        <Button title={busy ? 'Checking…' : 'Check my identity'} onPress={run} busy={busy} />
        <Button title="Not now" variant="ghost" onPress={() => setOpen(false)} />
      </Card>
    </>
  );
}

// ---- Proving the address: documents -----------------------------------------
function UploadDocuments({ verificationId, onDone, onError }: {
  verificationId: string;
  onDone: (message: string) => void;
  onError: (message: string) => void;
}) {
  const styles = useStyles();
  const [kinds, setKinds] = useState<ParkingDocumentKind[] | null>(null);
  const [kind, setKind] = useState<string | null>(null);
  const [documentDate, setDocumentDate] = useState<string | null>(null);
  const [file, setFile] = useState<{ dataBase64: string; contentType: string; filename: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useFocusEffect(useCallback(() => {
    let live = true;
    portal.parkingDocumentKinds()
      .then((k) => { if (live) setKinds(k); })
      .catch(() => { if (live) setKinds([]); });
    return () => { live = false; };
  }, []));

  const chosen = (kinds || []).find((k) => k.code === kind) || null;

  const choose = async () => {
    try {
      const f = await pickDocument();
      if (f) setFile({ dataBase64: f.dataBase64, contentType: f.contentType, filename: f.filename });
    } catch (e: any) { onError(e?.message || 'That file could not be read.'); }
  };

  const send = async () => {
    if (!kind) { onError('Say what kind of document this is. The council treats a lease and an electricity account differently, and a file name does not say which.'); return; }
    if (!file) { onError('Choose the document to send.'); return; }
    setBusy(true);
    try {
      await portal.addParkingEvidence(verificationId, { kind, documentDate, document: file });
      setFile(null); setDocumentDate(null); setKind(null);
      onDone('Your document is with the council. An officer will check it.');
    } catch (e: any) { onError(e?.message || 'That document could not be sent.'); }
    finally { setBusy(false); }
  };

  return (
    <>
      <SectionTitle>Proving you live there</SectionTitle>
      <Banner kind="info">
        The council&apos;s own records do not place you at this address, so it needs a document that does. An officer
        reads it; nothing is decided automatically.
      </Banner>
      {kinds === null ? <Loading label="Loading what the council accepts…" /> : (
        <>
          <FieldLabel required>What kind of document</FieldLabel>
          <Select
            title="What kind of document"
            value={kind}
            onChange={setKind}
            options={(kinds || []).map((k) => ({ value: k.code, label: k.isRequired ? `${k.name} (required)` : k.name }))}
            placeholder="Choose…"
          />
          {chosen?.guidance ? <Text style={styles.hint}>{chosen.guidance}</Text> : null}
          {chosen?.maxAgeMonths ? (
            <Text style={styles.hint}>
              This has to be no more than {chosen.maxAgeMonths} month{chosen.maxAgeMonths === 1 ? '' : 's'} old.
            </Text>
          ) : null}
          {chosen?.mustNameApplicant ? (
            <Text style={styles.hint}>
              It has to be in your own name. A document in somebody else&apos;s name is the commonest reason an
              officer cannot accept one.
            </Text>
          ) : null}
          {chosen?.maxAgeMonths ? (
            <>
              <FieldLabel>The date on the document</FieldLabel>
              <DateField label="The date on the document" value={documentDate} onChange={setDocumentDate} placeholder="Choose the date" allowPast />
            </>
          ) : null}
          <Button title={file ? `Chosen: ${file.filename}` : 'Choose a photo or PDF'} variant="ghost" onPress={choose} />
          <Button title={busy ? 'Sending…' : 'Send it to the council'} onPress={send} busy={busy} />
          <Text style={styles.hint}>
            The document is filed on your permit and is deleted with your account if you ever ask the council to
            erase your information.
          </Text>
        </>
      )}
    </>
  );
}

// ---- Proving the address: the posted code -----------------------------------
function EnterPostedCode({ verificationId, postedAt, expiresAt, address, onDone, onError }: {
  verificationId: string;
  postedAt?: string | null;
  expiresAt?: string | null;
  address?: string | null;
  onDone: (message: string) => void;
  onError: (message: string) => void;
}) {
  const styles = useStyles();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);

  const send = async () => {
    if (!code.trim()) { onError('Type the code from the council’s letter.'); return; }
    setBusy(true);
    try {
      await portal.confirmParkingCode(verificationId, code.trim());
      setCode('');
      onDone('Your address is confirmed.');
    } catch (e: any) { onError(e?.message || 'That code was not accepted.'); }
    finally { setBusy(false); }
  };

  return (
    <>
      <SectionTitle>The code the council posted</SectionTitle>
      <Banner kind="info">
        {postedAt
          ? `The council posted a code to ${address || 'the property'} on ${d(postedAt)}. Type it in below when it arrives.`
          : 'The council is preparing a letter with a code in it, addressed to the property. Type the code in here when it arrives.'}
      </Banner>
      <Field
        label="The six-digit code"
        required
        value={code}
        onChangeText={setCode}
        keyboardType="number-pad"
        maxLength={6}
        placeholder="000000"
      />
      <Text style={styles.hint}>
        You have five attempts{expiresAt ? `, and the code stops working after ${d(expiresAt)}` : ''}. This is the
        strongest address check there is, because only somebody at the address can open the letter.
      </Text>
      <Button title={busy ? 'Checking…' : 'Confirm the code'} onPress={send} busy={busy} />
    </>
  );
}

// ---- Changing the vehicle ----------------------------------------------------
function ChangeVehicle({ permitId, issued, onDone, onError }: {
  permitId: string;
  /** Whether the permit is live. Decides the words, not the rules: the server
   *  dates the change either way. */
  issued?: boolean;
  onDone: (message: string) => void;
  onError: (message: string) => void;
}) {
  const styles = useStyles();
  const [open, setOpen] = useState(false);
  const [plate, setPlate] = useState('');
  const [plateState, setPlateState] = useState('NSW');
  const [colour, setColour] = useState('');
  const [make, setMake] = useState('');
  const [model, setModel] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  const send = async () => {
    if (!plate.trim()) { onError('Type the registration number of the new vehicle.'); return; }
    setBusy(true);
    try {
      await portal.changeParkingVehicle(permitId, {
        plate: plate.trim(), plateState,
        colour: colour.trim() || null, make: make.trim() || null, model: model.trim() || null,
        reason: reason.trim() || null,
      });
      setOpen(false); setPlate(''); setColour(''); setMake(''); setModel(''); setReason('');
      onDone('The vehicle on your permit has been changed.');
    } catch (e: any) { onError(e?.message || 'The vehicle could not be changed.'); }
    finally { setBusy(false); }
  };

  if (!open) {
    return <Button title={issued ? 'Change the vehicle' : 'Correct the registration'} variant="ghost" onPress={() => setOpen(true)} />;
  }
  return (
    <Card>
      <Text style={styles.cardTitle}>{issued ? 'Change the vehicle' : 'Correct the registration'}</Text>
      <Text style={styles.hint}>
        {issued
          ? 'The permit covers the new vehicle from today. The old one stops being covered, so do not leave it parked in the area.'
          : 'Your application has not been issued yet, so this simply corrects the vehicle it is for. The council keeps a record of the change either way.'}
      </Text>
      <Field label="Registration number" required value={plate} onChangeText={setPlate} maxLength={10}
        autoCapitalize="characters" autoCorrect={false} placeholder="ABC12D" />
      <FieldLabel required>State it is registered in</FieldLabel>
      <Select title="State it is registered in" value={plateState} onChange={(v) => setPlateState(v || 'NSW')}
        options={PLATE_STATES.map((s) => ({ value: s, label: s }))} />
      <Field label="Colour" value={colour} onChangeText={setColour} placeholder="White" />
      <Field label="Make" value={make} onChangeText={setMake} placeholder="Toyota" />
      <Field label="Model" value={model} onChangeText={setModel} placeholder="Corolla" />
      <Field label="Why it changed" value={reason} onChangeText={setReason} placeholder="Sold the car" />
      <Text style={styles.hint}>
        Recorded with the change, so the council&apos;s file says a person asked for this and why.
      </Text>
      <Button title={busy ? 'Saving…' : 'Change the vehicle'} onPress={send} busy={busy} />
      <Button title="Cancel" variant="ghost" onPress={() => setOpen(false)} />
    </Card>
  );
}

// ---- Taking an application back ----------------------------------------------
function WithdrawApplication({ permitId, onDone, onError }: {
  permitId: string;
  onDone: (message: string) => void;
  onError: (message: string) => void;
}) {
  const styles = useStyles();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  const send = async () => {
    setBusy(true);
    try {
      const r = await portal.withdrawParkingPermit(permitId, { reason: reason.trim() || undefined });
      setOpen(false); setReason('');
      onDone(r?.note
        ? `Your application has been withdrawn. ${r.note}`
        : 'Your application has been withdrawn.');
    } catch (e: any) { onError(e?.message || 'The application could not be withdrawn.'); }
    finally { setBusy(false); }
  };

  if (!open) {
    return (
      <>
        <SectionTitle>If you no longer need it</SectionTitle>
        <Button title="Withdraw this application" variant="ghost" onPress={() => setOpen(true)} />
      </>
    );
  }
  return (
    <>
      <SectionTitle>Withdraw this application</SectionTitle>
      <Card>
        <Text style={styles.hint}>
          The council stops assessing it and your household gets its entitlement back, so you can apply again later.
          Anything you have already paid is not refunded automatically: the council will be in touch about it.
        </Text>
        <Field label="Why, if you would like to say" value={reason} onChangeText={setReason} placeholder="Moved out" />
        <Button title={busy ? 'Withdrawing…' : 'Yes, withdraw it'} variant="danger" onPress={send} busy={busy} />
        <Button title="Keep the application" variant="ghost" onPress={() => setOpen(false)} />
      </Card>
    </>
  );
}

/* ---- THEY LOST IT -----------------------------------------------------------
 *
 * The five reasons, in the resident's own words, and the SAME five the officer
 * at the counter chooses from: a council that reports on why its permits get
 * reprinted cannot have one list for the app and another for the desk.
 */
const LOST_REASONS = [
  { value: 'lost', label: 'I have lost it' },
  { value: 'stolen', label: 'It was stolen' },
  { value: 'damaged', label: 'It is damaged or cannot be read' },
  { value: 'not_delivered', label: 'It never arrived' },
  { value: 'council_error', label: 'The council printed it wrongly' },
];

function ReplacePermit({ permit, onDone, onError }: {
  permit: ResidentParkingPermit;
  onDone: (message: string) => void;
  onError: (message: string) => void;
}) {
  const styles = useStyles();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('lost');
  const [note, setNote] = useState('');
  const [quote, setQuote] = useState<ParkingReplacementQuote | null>(null);
  const [busy, setBusy] = useState(false);

  /* THE PRICE IS READ BACK FROM THE COUNCIL, with the reason, because the
     reason changes it: the council's own mistake is quoted at nil and the
     resident sees that before they ask rather than being charged and refunded. */
  useEffect(() => {
    if (!open) return;
    let live = true;
    setQuote(null);
    portal.parkingReplacementQuote(permit.id, reason)
      .then((q) => { if (live) setQuote(q); })
      .catch((e: any) => { if (live) onError(e?.message || 'The council could not be asked about a replacement.'); });
    return () => { live = false; };
  }, [open, reason, permit.id]);

  const send = async () => {
    setBusy(true);
    try {
      const r = await portal.replaceParkingPermit(permit.id, { reason, note: note.trim() || undefined });
      setOpen(false); setNote('');
      onDone(Number(r?.feeAmount) > 0
        ? `The council will send another permit. ${money(r.feeAmount)} has been added to this permit to pay.`
        : 'The council will send another permit. There is nothing to pay.');
    } catch (e: any) { onError(e?.message || 'The replacement could not be asked for.'); }
    finally { setBusy(false); }
  };

  if (!open) {
    return (
      <>
        <SectionTitle>If your permit is lost or damaged</SectionTitle>
        <Button title="Ask for another permit" variant="ghost" onPress={() => setOpen(true)} />
      </>
    );
  }

  const amount = Number(quote?.amount || 0);
  return (
    <>
      <SectionTitle>Ask for another permit</SectionTitle>
      <Card>
        <Text style={styles.hint}>
          Your permit keeps the same code and the same dates, so this does not start a new year and you do not
          have to apply again. What changes is the check number: the permit you have now stops being confirmed by
          it, so please destroy it or hand it in if you find it.
        </Text>
        <FieldLabel>What has happened to it</FieldLabel>
        <Select
          title="What has happened to it"
          value={reason}
          options={LOST_REASONS}
          onChange={(v) => setReason(v || 'lost')}
        />
        {quote && quote.allowed === false ? (
          <Banner kind="error">{quote.refusal}</Banner>
        ) : (
          <Text style={styles.hint}>
            {!quote ? 'Checking what the council charges…'
              : reason === 'council_error'
                ? 'There is nothing to pay. The council printed it wrongly, so it replaces it free.'
                : amount > 0
                  ? `The council charges ${money(amount)} to send another permit. It is added to this permit and you can pay it from this screen.`
                  : 'There is nothing to pay for a replacement at this council.'}
          </Text>
        )}
        <Field
          label="Anything you would like to tell the council"
          value={note}
          onChangeText={setNote}
          placeholder="It was in the car that was broken into on Tuesday"
        />
        {!quote || quote.allowed !== false ? (
          <Button
            title={busy ? 'Asking…' : amount > 0 ? `Ask for another and add ${money(amount)}` : 'Ask for another permit'}
            onPress={send}
            busy={busy}
          />
        ) : null}
        <Button title="Never mind" variant="ghost" onPress={() => setOpen(false)} />
      </Card>
    </>
  );
}

// ---- Visitor day passes ------------------------------------------------------
function VisitorDays({ permit, onDone, onError }: {
  permit: ResidentParkingPermit;
  onDone: (message: string) => void;
  onError: (message: string) => void;
}) {
  const styles = useStyles();
  const [bal, setBal] = useState<VisitorBalance | null>(null);
  const [useDate, setUseDate] = useState<string | null>(today());
  const [plate, setPlate] = useState('');
  const [plateState, setPlateState] = useState('NSW');
  const [anyVehicle, setAnyVehicle] = useState(false);
  const [busy, setBusy] = useState(false);
  const [propertyId, setPropertyId] = useState<string | null>(null);

  /* The balance is read against the PROPERTY, because a visitor quota belongs to
     the dwelling. The resident's own property list is where the id comes from,
     and the server refuses a property that is not on their account. */
  useFocusEffect(useCallback(() => {
    let live = true;
    portal.properties()
      .then((props) => {
        const match = props.find((x) => x.isCurrent && x.address === permit.address) || props.find((x) => x.isCurrent);
        if (!live || !match) return;
        setPropertyId(match.propertyId);
        return portal.visitorPasses(match.propertyId).then((b) => { if (live) setBal(b); });
      })
      .catch(() => { /* the card below simply does not draw a balance */ });
    return () => { live = false; };
  }, [permit.address]));

  const activate = async () => {
    if (!propertyId) { onError('The council could not work out which of your properties this permit belongs to.'); return; }
    if (!useDate) { onError('Choose the day the visitor is coming.'); return; }
    setBusy(true);
    try {
      const r = await portal.activateVisitorPass({
        propertyId, useDate,
        plate: anyVehicle ? null : (plate.trim() || null),
        plateState: anyVehicle ? null : plateState,
      });
      setPlate('');
      onDone(r?.note || 'The day pass is active.');
      const b = await portal.visitorPasses(propertyId);
      setBal(b);
    } catch (e: any) { onError(e?.message || 'That day could not be activated.'); }
    finally { setBusy(false); }
  };

  const cancel = async (dayId: string) => {
    setBusy(true);
    try {
      await portal.cancelVisitorPass(dayId);
      onDone('The day has been given back to your allowance.');
      if (propertyId) setBal(await portal.visitorPasses(propertyId));
    } catch (e: any) { onError(e?.message || 'That day could not be given back.'); }
    finally { setBusy(false); }
  };

  const activeDays = (bal?.days || []).filter((x) => x.useDate >= today());

  return (
    <>
      <SectionTitle>Visitor days</SectionTitle>
      <Banner kind="info">
        There is nothing to hang in a windscreen. You activate a day for a particular car, and a parking officer
        checking that registration sees it. The same day cannot be used on two cars, and a photocopy is worth
        nothing, because the paper was never the permit.
      </Banner>
      {bal ? (
        <Card>
          <Text style={styles.cardTitle}>
            {bal.remaining} of {bal.passes} days left
          </Text>
          <Text style={styles.meta}>
            Counted against {bal.period}
            {bal.books?.[0]?.areaName ? ` · ${bal.books[0].areaName}` : ''}
          </Text>
          {/* THE CAP IS ON THE PROPERTY, NOT ON WHAT THEY BOUGHT. A resident
              who bought two lots of twenty-five has fifty days of paper and
              twenty-five days of entitlement, and only one of those numbers
              is the truth about what they may do. */}
          {bal.capNote ? <Text style={styles.suspended}>{bal.capNote}</Text> : null}
          {activeDays.length > 0 && (
            <View style={styles.top3}>
              {activeDays.map((day) => (
                <View key={day.id} style={styles.dayRow}>
                  <View style={styles.fill}>
                    <Text style={styles.dayDate}>{d(day.useDate)}</Text>
                    <Text style={styles.meta}>
                      {day.plate || 'Any vehicle at this address'}
                      {day.activatedByResident === false ? ' · activated at the council counter' : ''}
                    </Text>
                  </View>
                  {day.useDate > today() ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Give back the day pass for ${d(day.useDate)}`}
                      onPress={() => cancel(day.id)}
                      style={styles.giveBack}
                    >
                      <Text style={styles.giveBackText}>Give it back</Text>
                    </Pressable>
                  ) : null}
                </View>
              ))}
              <Text style={styles.hint}>
                A day that has not arrived yet can be given back to your allowance. A day that has passed cannot,
                because then the allowance would never run out.
              </Text>
            </View>
          )}
        </Card>
      ) : null}

      <FieldLabel required>The day the visitor is coming</FieldLabel>
      <DateField label="The day the visitor is coming" value={useDate} onChange={setUseDate} placeholder="Choose the day" />
      <CheckRow
        label="I do not know which car yet"
        value={anyVehicle}
        onChange={setAnyVehicle}
      />
      {anyVehicle ? (
        <Text style={styles.hint}>
          The day will cover any vehicle parked at your address. Naming the car is better if you can: it is the
          part a parking officer can confirm.
        </Text>
      ) : (
        <>
          <Field label="The visitor's registration number" value={plate} onChangeText={setPlate} maxLength={10}
            autoCapitalize="characters" autoCorrect={false} placeholder="ABC12D" />
          <FieldLabel>State</FieldLabel>
          <Select title="State" value={plateState} onChange={(v) => setPlateState(v || 'NSW')}
            options={PLATE_STATES.map((s) => ({ value: s, label: s }))} />
        </>
      )}
      <Button title={busy ? 'Activating…' : 'Activate this day'} onPress={activate} busy={busy} />
    </>
  );
}

const useStyles = makeStyles(() => ({
  /* The permit block. Deliberately the one piece of this app that looks like a
     card rather than a form: it is the thing the resident came to see. */
  permit: {
    backgroundColor: colors.card, borderRadius: radius.lg, padding: spacing(5),
    marginBottom: spacing(4), borderWidth: 2, borderColor: colors.brand, ...shadow.card,
  },
  permitHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  permitType: { fontSize: fs(15), fontWeight: '700', color: colors.text, flex: 1 },
  permitCode: { fontSize: fs(30), fontWeight: '800', letterSpacing: 2, color: colors.brand, marginTop: spacing(2) },
  permitPlate: { fontSize: fs(20), fontWeight: '700', letterSpacing: 2, color: colors.text, marginTop: spacing(1) },
  permitArea: { fontSize: fs(14), color: colors.text, marginTop: spacing(2) },
  permitSign: { fontSize: fs(12.5), color: colors.textDim, marginTop: spacing(1) },
  permitDates: { fontSize: fs(13), color: colors.text, marginTop: spacing(2) },
  permitNothing: { fontSize: fs(12.5), color: colors.textDim, lineHeight: 18, marginTop: spacing(3) },
  /* MONOSPACED AND SPACED OUT, because this is read aloud to an officer or
     typed by one off a screen held at arm's length. */
  permitCheck: { fontSize: fs(14), color: colors.text, fontWeight: '700', letterSpacing: 1, marginTop: spacing(2) },
  pill: { borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 3 },
  pillText: { fontSize: fs(11), fontWeight: '600' },
  next: { fontSize: fs(14), lineHeight: 21, color: colors.text, marginBottom: spacing(2) },
  cardTitle: { fontSize: fs(15), fontWeight: '700', color: colors.text, marginBottom: spacing(1) },
  meta: { color: colors.textDim, fontSize: fs(12.5), lineHeight: 18 },
  metaDue: { color: colors.brand, fontWeight: '700' },
  suspended: { color: colors.danger, fontSize: fs(13), lineHeight: 19, marginTop: spacing(2), fontWeight: '600' },
  hint: { color: colors.textDim, fontSize: fs(12.5), lineHeight: 18, marginTop: spacing(2), marginBottom: spacing(2) },
  vehPlate: { fontSize: fs(20), fontWeight: '800', letterSpacing: 2, color: colors.text },
  vehState: { fontSize: fs(13), fontWeight: '600', color: colors.textDim, letterSpacing: 0 },
  dayRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: spacing(2), borderTopWidth: 1, borderTopColor: colors.line },
  dayDate: { fontSize: fs(14), fontWeight: '600', color: colors.text },
  /* 44 high and 44 wide at the minimum. react-native-web ignores hitSlop
     entirely, so a control that leaned on it would be the size of its words on
     the build councils actually serve. */
  giveBack: {
    minHeight: 44, minWidth: 110, paddingHorizontal: spacing(3), borderRadius: radius.sm,
    borderWidth: 1, borderColor: colors.brand, alignItems: 'center', justifyContent: 'center',
  },
  giveBackText: { color: colors.brand, fontSize: fs(13), fontWeight: '700' },
  /* moved from inline styles (Styling R3) */
  top3: { marginTop: spacing(3) },
  fill: { flex: 1 },
}));
