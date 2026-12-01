import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Image, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '../components/icons';
import { colors, radius, spacing, tint, type, makeStyles, fs } from '../theme';
import { Banner, Button, Card, EmptyState, Loading } from '../components/ui';
import { CheckRow, FieldLabel, Select } from '../components/inputs';
import { DateField } from '../components/Calendar';
import { Screen } from '../components/Screen';
import { portal } from '../api/portal';
import { IntakeField, PortalProperty, ReferralAuthority, ServiceRequestType, TypeLocations } from '../api/types';
import { AuthorityAnswer } from '../components/AuthorityCard';
import { PickedImage, pickImage, webReadableCopy } from '../util/image';
import { currentPosition, locationAvailable } from '../util/place';
import { PhotoChooser } from '../components/PhotoChooser';
import { MapPicker } from '../components/MapPicker';
import { ContactCouncilButton } from '../components/ContactLink';
import { clearDraft, loadDraft, saveDraft } from '../util/draft';
import { useAuth } from '../auth/AuthContext';
import type { AppScreenProps } from '../navigation/types';
import { CollectionNotice, HelpSuggestions } from './HelpScreens';

/**
 * What the AI made of the resident's words, held so the screen can show it back
 * to them before anything is created. Never a decision on its own: every field
 * here is drawn on the review card beside a control that changes it.
 */
type AiReading = {
  typeName: string;
  category: string | null;
  address: string | null;
  /** Which engine read it, and which API build did the reading. Shown to the
   *  resident because the commonest false report on this system is a server
   *  left running from a previous release. */
  engine: string;
  build?: string;
};

/**
 * Report something to the council: choose the kind of request, say where and
 * what, and lodge it. The AI reads a plain-words description and fills the form
 * in; the resident checks it and submits.
 *
 * THE DEFECT THIS SCREEN WAS REBUILT AROUND. A resident typed "there are bees on
 * the land at 2 Worth Street, Chullora", and a request was created for
 * Overgrown Vegetation on Council Land without her ever being shown that type.
 * Nothing auto-submitted: the AI endpoint creates nothing, and it never did. The
 * path was the screens. A separate AI screen took her description, called the
 * classifier, and pushed her here with `aiTypeId` set; this screen read that
 * parameter and opened on STEP 2, whose primary footer button is the one that
 * lodges the request. Step 2 asks about location and the type's own questions,
 * so the request type appeared nowhere on it. She pressed Continue, then the one
 * obvious button on the page, and a request she had never seen the type of was
 * lodged.
 *
 * Three rules now hold, and each is a thing that was missing:
 *
 *   1. The AI runs on step 1 and the resident STAYS there, with what it decided
 *      drawn in a card and the category and type pickers underneath it, filled
 *      in and editable. Nothing is skipped and nothing is hidden.
 *   2. Step 2 opens with what is being reported, in words, and a way back to
 *      change it. No step of this form is ever reached without the request type
 *      being legible on it.
 *   3. The button that lodges the request says "Submit this request", and it is
 *      never the button a resident presses expecting to go on to the next step.
 */
/**
 * How many photographs go on one report.
 *
 * Five, matching the server's own cap in PortalService.MAX_REPORT_PHOTOS, which
 * is the one that is actually enforced. This copy exists so the resident is told
 * before waiting for a sixth photograph to be read and encoded on mobile data,
 * and the two are asserted against each other in db/snapreporttest.js so they
 * cannot drift into a screen that offers what the server refuses.
 */
const MAX_PHOTOS = 5;

export function NewServiceRequestScreen({ route, navigation }: AppScreenProps<'NewServiceRequest'>) {
  const styles = useStyles();
  const { isModuleOn } = useAuth();
  const preselectProperty = route.params?.propertyId;
  const draftId = route.params?.draftId;
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const deleteThisDraft = async () => {
    if (!draftId) return;
    setDeleting(true);
    try { await portal.deleteServiceRequest(draftId); try { await clearDraft(`service_request_${draftId}`); } catch {} navigation.navigate('ServiceRequests' as never); }
    catch (e: any) { setError(e?.message || 'Could not delete this draft.'); setDeleting(false); }
  };
  /* Arrived through "Describe it and we'll sort it" rather than "Create a
     Request". SAME SCREEN either way - this only decides where the cursor
     starts, so the resident who chose the describe-it door is typing straight
     away instead of reading a form to find out where the AI is. */
  const startWithAi = route.params?.ai === true && !route.params?.draftId;

  // Always step 1. A resident never arrives on the step whose primary button
  // lodges the request: they walk onto it, having seen the request type.
  const [step, setStep] = useState<1 | 2>(1);
  // reference data
  const [types, setTypes] = useState<ServiceRequestType[] | null>(null);
  const [properties, setProperties] = useState<PortalProperty[]>([]);
  // The location rule for the CHOSEN type, straight from the server — which
  // kinds it accepts, whether one is compulsory, which to preselect.
  const [locRule, setLocRule] = useState<TypeLocations | null>(null);
  /* WHICH TYPE THE RULE IN HAND ACTUALLY DESCRIBES.
   *
   * The rule is fetched per type, and the fetch is not instant, so there are two
   * states that both look like "locRule" and are not the same thing: no rule
   * yet, and last type's rule. Keeping the type beside it is what lets the rest
   * of the screen tell them apart, and `locRuleReady` below is the whole point
   * of it. See `draftPending`. Nothing is inferred from a timer. */
  const [locRuleTypeId, setLocRuleTypeId] = useState<string | null>(null);
  const [fields, setFields] = useState<IntakeField[]>([]);
  // step 1
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [typeId, setTypeId] = useState<string | null>(null);
  /* There is no `wantPhoto` any more. It backed an "Upload Photo: Yes / No"
     question that decided nothing — not attaching a photo is what happens when
     you attach no photo — and it stood between a resident and the camera. The
     photos themselves are the whole state.

     A LIST, not one photo. Every piece of advice about reporting a defect says
     the same thing: a close-up of the problem and a wide shot showing where it
     is. One photograph makes a resident choose between the two, and the one they
     pick is the close-up, which is the one a crew cannot navigate from. The order
     is kept because it is the resident's own explanation, and it is what the
     server stores as `seq`. */
  const [photos, setPhotos] = useState<PickedImage[]>([]);
  /**
   * Add one, refusing the sixth rather than silently dropping it.
   *
   * The server refuses it too, and that is the one that counts. This is here so
   * the resident finds out BEFORE waiting for a sixth photograph to be read and
   * base64-encoded on mobile data, and so the message is about what to do next
   * rather than about a request that failed.
   */
  const addPhoto = useCallback((image: PickedImage) => {
    setPhotos((prev) => (prev.length >= MAX_PHOTOS ? prev : [...prev, image]));
    setPhotoNote(null);
  }, []);

  /* ---- "Use my location" -------------------------------------------------
   *
   * The resident is standing next to the problem. Their phone knows where that
   * is, and typing an address is asking them for something they already have.
   *
   * What comes back is NOT accepted silently. The coordinate is turned into an
   * address by the council's OWN register (see SrService.reverseGeocode: no
   * third party, works offline, and it answers with a real property rather than
   * a string), and the resident is shown what it found and confirms it. That
   * matters because the position is where the PHONE is, which is not always
   * where the problem is — somebody reporting a blocked drain from their kitchen
   * window is forty metres from it, and only they know that.
   */
  const [placing, setPlacing] = useState(false);
  const [photoUsedDevice, setPhotoUsedDevice] = useState(false);
  const [place, setPlace] = useState<{
    latitude: number; longitude: number; accuracyMetres: number | null; summary: string;
    property: { id: string; label: string } | null; fromMap?: boolean;
  } | null>(null);

  /* Build 33 (item 19): the same naming and confirming, whether the point came
     from the phone or from a pin the resident placed on the map. */
  const placeAt = useCallback(async (latitude: number, longitude: number, accuracyMetres: number | null, fromMap = false) => {
    {
      /* A fix the device itself says could be a kilometre out is not a place to
         send a crew. Kept and offered anyway, with the number said out loud,
         because "somewhere around here" plus a typed description beats nothing —
         but the resident gets to see how rough it is before they accept it. */
      let answer: Awaited<ReturnType<typeof portal.whereIsThis>> | null = null;
      /* A failure here is NOT a failure of the button. The resident still has a
         position; what we could not do is give it a name. So the coordinate is
         kept and used, and the sentence says to describe the spot. */
      try { answer = await portal.whereIsThis(latitude, longitude, accuracyMetres); } catch { answer = null; }
      setPlace({
        latitude, longitude, accuracyMetres, fromMap,
        summary: answer?.summary || 'We could not match that to an address, so please describe where it is.',
        property: answer?.property ? { id: answer.property.id, label: answer.property.label } : null,
      });
      /* The address box is FILLED IN rather than replaced by a chip, so the
         resident can correct it in place — "the drain outside number 12", not
         "12 Kentucky Street" — which is the thing they would otherwise have to
         delete our answer to say. */
      if (answer?.property?.label) setLocText(answer.property.label);
      else if (answer?.external?.label) setLocText(answer.external.label);
      else if (answer?.streets?.length) setLocText(answer.streets[0].name);
    }
  }, []);

  const useMyLocation = useCallback(async () => {
    setPlacing(true);
    setError(null);
    setPlaceNote(null);
    try {
      const got = await currentPosition();
      if ('failure' in got) { setPlaceNote(got.failure.message); return; }
      const { latitude, longitude, accuracyMetres } = got.position;
      await placeAt(latitude, longitude, accuracyMetres);
    } finally {
      setPlacing(false);
    }
  }, [placeAt]);

  /* ---- Pick on a map (build 33, item 19) ---------------------------------
   * Opens where the problem was last put, else the council's map centre. */
  const [mapStart, setMapStart] = useState<{ lat: number; lng: number } | null>(null);
  const openMap = useCallback(async () => {
    setPlaceNote(null);
    if (place) { setMapStart({ lat: place.latitude, lng: place.longitude }); return; }
    let start = { lat: -33.8688, lng: 151.2093 };
    try { const cfg = await portal.appConfig(); if (cfg.map) start = { lat: cfg.map.lat, lng: cfg.map.lng }; } catch { /* the default centre */ }
    setMapStart(start);
  }, [place]);
  const usePin = useCallback(async (lat: number, lng: number) => {
    setMapStart(null);
    setPlacing(true);
    try { await placeAt(lat, lng, null, true); } finally { setPlacing(false); }
  }, [placeAt]);
  // step 2
  const [locationCode, setLocationCode] = useState<string | null>(preselectProperty ? 'linked_property' : null);
  const [locProperty, setLocProperty] = useState<string | null>(preselectProperty ?? null);
  const [locText, setLocText] = useState('');
  const [description, setDescription] = useState('');
  const descRef = useRef<any>(null);
  const [intake, setIntake] = useState<Record<string, string>>({});
  // Register-matched address suggestions the resident can tap on step 2, filled
  // in when the AI matches their words against the council's address register.
  const [addrSuggestions, setAddrSuggestions] = useState<string[]>([]);
  /* 26 November testing: the address is chosen from the council's own property
     register as it is typed, not left as free text. */
  const [addrLive, setAddrLive] = useState<string[]>([]);
  const [addrChosen, setAddrChosen] = useState<string | null>(null);
  const addrLiveReq = useRef(0);
  useEffect(() => {
    const q = locText.trim();
    if (q.length < 3 || q === addrChosen) { setAddrLive([]); return; }
    // No timer: every keystroke asks, and only the newest answer is shown.
    const my = ++addrLiveReq.current;
    portal.addressSearch(q)
      .then((r: any) => { if (my === addrLiveReq.current) setAddrLive(Array.isArray(r) ? r.slice(0, 8) : []); })
      .catch(() => { if (my === addrLiveReq.current) setAddrLive([]); });
  }, [locText, addrChosen]);
  // ui
  const [aiBusy, setAiBusy] = useState(false);
  /* Build 27: what was read from a photo, shown for the resident to check. */
  const [photoReading, setPhotoReading] = useState<any | null>(null);
  const [priority, setPriority] = useState<string | null>(null);
  /**
   * What the AI decided, shown back on step 1 as a card the resident reads
   * before anything exists. This is the review that was missing: the old AI
   * journey carried its answer forward in a route parameter and drew it nowhere.
   */
  const [aiReading, setAiReading] = useState<AiReading | null>(null);
  /**
   * The best reading of the resident's words is a request this council does not
   * take online, so the server has named the service and said what to do instead
   * of substituting a type that happens to be lodgeable. Bees on council land
   * was one of these, and substituting is exactly how a swarm became overgrown
   * vegetation.
   */
  const [aiReferral, setAiReferral] = useState<{ typeName: string; instructions: string; authorities: ReferralAuthority[] } | null>(null);
  /**
   * What the AI just did, said in a sentence next to the box that produced it.
   *
   * It carries its own kind because the two outcomes are not the same news. A
   * classification the resident should check is information; a description the
   * classifier could not place is a dead end they have to act on, and it has to
   * be announced assertively rather than waiting politely for a gap. Before
   * this it was a bare string in dim grey, which is how "the AI is not
   * returning anything meaningful" happens: the screen had in fact decided
   * something and said so in the quietest voice it had.
   */
  const [aiNote, setAiNote] = useState<{ kind: 'info' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState<'submit' | 'draft' | null>(null);
  const [error, setError] = useState<string | null>(null);
  /**
   * The camera was refused and the photo library was opened instead — or
   * anything else about a photo the resident should be told. It goes in this
   * screen's own live-region Banner rather than in a view of its own: a notice
   * that arrives carrying its own container is a notice a blind resident never
   * hears (WCAG 4.1.3). PhotoChooser deliberately holds no message for exactly
   * this reason.
   */
  const [photoNote, setPhotoNote] = useState<string | null>(null);
  /** Why "use my location" did not work, in words written for that particular
   *  failure. A browser that has been told no will not ask again, so "try
   *  again" is the wrong sentence for it; see util/place.ts. */
  const [placeNote, setPlaceNote] = useState<string | null>(null);
  /* Which control the message above is about, and a per-instance id to point at
   * it with. The wording stays in the one banner — repeating it under the box
   * would say the same sentence twice — and the box says it is the one at fault
   * and where the reason is (WCAG 3.3.1 Error Identification, Level A). A
   * useId rather than a constant because React Navigation keeps the screen you
   * came from mounted underneath this one. */
  const [errorField, setErrorField] = useState<'description' | 'location' | null>(null);
  /* The questions a press on Submit found empty, so each can be outlined in the
     same red as the message rather than left for the resident to find. */
  const [missingKeys, setMissingKeys] = useState<string[]>([]);
  const ERROR_ID = React.useId();
  // Possible-duplicate prompt shown in-screen (works on web + native, unlike Alert).
  const [dup, setDup] = useState<{ matches: any[]; count: number } | null>(null);
  /**
   * The end of the journey: what happened, with the reference number, on a
   * screen of its own.
   *
   * Both endings used to be `navigation.goBack()` and nothing else. A lodged
   * request took the resident back to the list with no reference number and no
   * word of thanks; a report LINKED to somebody else's request set a "Your
   * report is now linked to SR-…" notice and navigated away in the same tick,
   * so that sentence was never on screen for a single frame. This is the same
   * confirmation the councillor-request wizard ends with — the two forms are
   * deliberately the same journey, so they finish the same way.
   */
  const [done, setDone] = useState<{ reference?: string; id?: string; linkedTo?: string; reports?: number } | null>(null);

  const load = useCallback(async () => {
    try {
      const [t, p] = await Promise.all([portal.serviceRequestTypes(), portal.properties()]);
      setTypes(t);
      setProperties(p);
    } catch (e: any) {
      setError(e?.message || 'Could not load the request form.');
      setTypes([]);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  // Editing an existing DRAFT: prefill EVERY saved field from it once the
  // reference data is available — including the intake answers — so nothing the
  // resident already entered is lost when they save again.
  const [prefilled, setPrefilled] = useState(false);
  const [draftError, setDraftError] = useState<string | null>(null);
  // Bumped by the "Try again" button, to send the effect round once more.
  const [draftAttempt, setDraftAttempt] = useState(0);
  /**
   * The draft was asked for and has not arrived. NOTHING may be saved while this
   * is true.
   *
   * Saving here is not a no-op, it is destructive. `submit(true)` skips every
   * validation guard (they are all `if (!asDraft)`), so a blank form saves
   * happily, and `performCreate` then sends `description`, `propertyId` and
   * `location` as undefined against the draft's own id. The server's UPDATE does
   * not COALESCE those three, so it writes NULL over the description, the
   * property and the location text the resident had already saved. Editing a
   * draft must never drop saved fields, so the way to keep that rule when the
   * load fails is to refuse to save at all.
   */
  /* THE SECOND HALF OF THE SAME RULE, AND THE ONE THAT WAS MISSING.
   *
   * `prefilled` only says the draft's own fields are in hand. The location is
   * not saved from those fields alone: `performCreate` sends `propertyId` and
   * `location` only when `selectedLoc.input` says which of the two this type
   * uses, and `selectedLoc` comes from the type's LOCATION RULE, a second
   * request that lands later than the draft does.
   *
   * So there was a window, between the draft arriving and its type's rule
   * arriving, in which `draftPending` was already false and `input` was still
   * undefined. Save in that window and both ternaries in `performCreate` fall
   * to `undefined`, the server's UPDATE does not COALESCE either column, and
   * the resident's saved property and location text are overwritten with NULL.
   * They then have to find and retype the address they had already given.
   *
   * The fix is to wait for the state the save depends on, not for a length of
   * time: a sleep would be the same bug with a better-looking race. A type with
   * no rule yet is not ready; a draft with no type at all has no rule to wait
   * for and is ready; a rule left over from a different type is not this type's
   * rule and does not count. */
  const locRuleReady = !typeId || locRuleTypeId === typeId;
  const draftPending = !!draftId && (!prefilled || !locRuleReady);
  useEffect(() => {
    if (!draftId || prefilled || !types) return;
    setDraftError(null);
    portal.serviceRequest(draftId).then((d) => {
      if (d?.typeId) { setCategoryId(d.categoryId || d.category || null); setTypeId(d.typeId); }
      if (d?.description) setDescription(d.description);
      if (d?.locationKind) setLocationCode(d.locationKind);
      if (d?.propertyId) setLocProperty(d.propertyId);
      else if (d?.location) setLocText(d.location);
      // Re-load the saved intake answers so a re-save keeps them all.
      if (d?.intakeData && typeof d.intakeData === 'object') {
        const init: Record<string, string> = {};
        for (const [k, v] of Object.entries(d.intakeData)) init[k] = v == null ? '' : String(v);
        if (Object.keys(init).length) setIntake((s) => ({ ...s, ...init }));
      }
      // Set HERE, once the answers are actually in hand. It used to be set
      // before the request went out, which meant a failure was never retried and
      // never mentioned: a server restart or a moment's dropout left the
      // resident on a blank form that looked like a brand new request, and
      // saving it wrote over the draft they had opened to carry on with.
      setPrefilled(true);
    }).catch((e: { message?: string }) => {
      // The server's own reason, ended with a full stop so it runs on into the
      // sentence telling the resident what to do about it.
      const why = e?.message?.trim() || 'Could not open that draft.';
      setDraftError(`${why.endsWith('.') ? why : `${why}.`} Nothing has been saved over it, and nothing can be until it loads. Tap “Try again”, or go back and open the draft again from your draft requests.`);
    });
  }, [draftId, prefilled, types, draftAttempt]);

  /* ==================================================================
   * THE HALF-FINISHED REPORT, KEPT ON THE DEVICE
   * ==================================================================
   *
   * Everything above this line lived in React state and nowhere else. Close the
   * app, drop the connection, take a telephone call on the phone you are typing
   * on — and a resident who had photographed a pothole, written what was wrong
   * with it and half-answered the council's own questions had nothing at all.
   * They do not start again. They ring the council, and they tell people the
   * app does not work.
   *
   * "Save as draft" was not the answer to that, and this is the part worth
   * being clear about: it is a NETWORK CALL. Offline — which is exactly when a
   * resident needs an escape hatch from an unfinished form — the one way out of
   * this screen needed the connection they did not have.
   *
   * So the form is written to the DEVICE as it is filled in, through
   * util/draft.ts, which is the store the venue-booking wizard has used all
   * along. It is scoped to the signed-in resident's customer id and cleared at
   * sign-out; see that file for why both are needed and not just one.
   *
   * ---- WHAT IS KEPT, AND THE ONE THING THAT IS NOT --------------------------
   *
   * Everything the resident typed or chose. NOT the photograph, and that is a
   * deliberate limit rather than an oversight: this store is SecureStore on a
   * phone, where a value over about two kilobytes is not reliably storable on
   * Android, and `localStorage` in the browser, where the quota is a few
   * megabytes for the whole origin. A base64 photograph is between a few
   * hundred kilobytes and ten megabytes. Writing one would not "sometimes fail"
   * — it would fail on the largest and most important reports, and because the
   * store swallows its own errors it would take the description and the address
   * down with it, silently. So the photograph is left out, the fact that there
   * was one is remembered, and the resident is told in the restore notice that
   * it is the one thing to add again. Losing a photograph is a nuisance;
   * losing the report is a phone call to the council.
   *
   * ---- WHICH DRAFT IS WHICH ------------------------------------------------
   *
   * A new report and an existing server-side draft are different things and get
   * different keys, so opening a saved draft to finish it cannot collide with a
   * new report started and abandoned last week.
   */
  const localDraftName = draftId ? `service_request_${draftId}` : 'service_request_new';
  /** What was brought back, shown in a live region with the way to undo it. */
  const [restoredNote, setRestoredNote] = useState<string | null>(null);
  /** The device has been asked. NOTHING is written back before it has been. */
  const [restoreDone, setRestoreDone] = useState(false);

  useEffect(() => {
    if (restoreDone) return;
    /* An existing SERVER draft is the source of truth for what was saved; the
       device copy holds only the edits made since it was opened. So it is
       applied after the server's answer has landed, never over the top of a
       form that has not filled itself in yet — the same rule `draftPending`
       enforces for saving. */
    if (draftId && !prefilled) return;
    let alive = true;
    loadDraft<any>(localDraftName).then((d) => {
      if (!alive) return;
      if (d && typeof d === 'object') {
        if (d.categoryId) setCategoryId(d.categoryId);
        if (d.typeId) setTypeId(d.typeId);
        if (d.description) setDescription(d.description);
        if (d.locationCode) setLocationCode(d.locationCode);
        if (d.locProperty) setLocProperty(d.locProperty);
        if (d.locText) setLocText(d.locText);
        if (d.intake && typeof d.intake === 'object') {
          setIntake((s) => ({ ...s, ...d.intake }));
        }
        /* THE STEP IS DELIBERATELY NOT RESTORED. A resident must never arrive
           on the step whose primary button lodges the request — that is the
           defect this whole screen was rebuilt around (see the note at the
           top), and restoring somebody onto step 2 would put it back through a
           side door. They walk onto it, having seen the request type. */
        const anything = d.description || d.typeId || d.locText || (d.intake && Object.keys(d.intake).length);
        if (anything) {
          setRestoredNote(
            'We kept what you had written on this device, so you can carry on where you left off.'
            + (d.hadPhoto ? ' The photos are the one thing we could not keep — please add them again.' : '')
            + ' Nothing has been sent to the council.',
          );
        }
      }
      setRestoreDone(true);
    }).catch(() => { if (alive) setRestoreDone(true); });
    return () => { alive = false; };
  }, [localDraftName, draftId, prefilled, restoreDone]);

  /* Written on every change, with no timer of any kind in front of it.
     NOTHING IN THIS SCREEN MAY WAIT ON A CLOCK (db/residentmoduletest.js fails
     the build for any timer at all in this file), and a debounce would be wrong
     thing anyway: the write costs a fraction of a millisecond, and the moment
     worth protecting is the one between the last keystroke and the app being
     closed. Two guards, both of which exist to avoid writing a blank over
     something real: never before the device has been read, and never while a
     server draft is still arriving. */
  useEffect(() => {
    if (!restoreDone) return;
    if (draftId && !prefilled) return;
    const anything = description.trim() || typeId || locText.trim()
      || Object.values(intake).some((v) => String(v ?? '').trim());
    // An untouched form is not a draft. Saving one would mean a resident who
    // opened the screen and backed out is greeted by "we kept what you had
    // written" over an empty form the next time they come in.
    if (!anything) return;
    saveDraft(localDraftName, {
      categoryId, typeId, description, locationCode, locProperty, locText, intake,
      // Not the photo itself — see the note above. Only that there was one, so
      // the restore notice can say what to add again.
      hadPhoto: photos.length > 0,
    });
  }, [restoreDone, draftId, prefilled, localDraftName,
    categoryId, typeId, description, locationCode, locProperty, locText, intake, photos]);

  /** Throw the device copy away. Called when the request is lodged, when it is
   *  saved to the server as a draft (the server now holds it), and when the
   *  resident says "Start again". */
  const forgetLocalDraft = useCallback(() => {
    setRestoredNote(null);
    clearDraft(localDraftName);
  }, [localDraftName]);

  /** Empty the form and forget what was kept on the device — "Start again". */
  const startAgain = useCallback(() => {
    setStep(1); setTypeId(null); setCategoryId(null);
    setDescription(''); setIntake({}); setLocText(''); setLocProperty(null);
    setPhotos([]); setPhotoNote(null); setPlace(null); setPlaceNote(null); setError(null); setErrorField(null);
    setAiNote(null); setAiReading(null); setAiReferral(null); setAddrSuggestions([]);
    forgetLocalDraft();
  }, [forgetLocalDraft]);

  // Load the chosen type's intake fields AND its location rule together — both
  // belong to the type, and neither can be guessed from the catalogue.
  useEffect(() => {
    if (!typeId) { setFields([]); setLocRule(null); setLocRuleTypeId(null); return; }
    let alive = true;
    // Swallowing this drew step 2 with no "Additional information" at all, so a
    // question the council had made compulsory was never asked and the submit
    // was refused for a box that was not on the screen. Say it, exactly as the
    // location rule below already does.
    portal.serviceRequestTypeFields(typeId).then((f) => { if (alive) setFields(f); })
      .catch((e: { message?: string }) => {
        if (alive) setError(e?.message || 'Could not load the extra questions for this request type. Close this form and open it again to try once more.');
      });
    const ruleFor = typeId;
    portal.serviceRequestTypeLocations(ruleFor).then((r) => {
      if (!alive) return;
      setLocRule(r);
      // Stamped with the type it describes, and only ever together with it.
      // `draftPending` reads this to know the save has everything it needs.
      setLocRuleTypeId(ruleFor);
      // Drop a location kind this type does not accept — it can be left over
      // from a previously chosen type, or arrive as an AI prefill — and take
      // the server's suggested default when nothing valid is selected.
      setLocationCode((cur) => {
        const keep = cur && r.options.some((o) => o.code === cur) ? cur : null;
        return keep ?? r.defaultCode;
      });
      // Losing this answer means the form cannot ask for a location at all, so
      // say so rather than presenting a step with a silently missing question.
    }).catch((e: any) => {
      if (!alive) return;
      const why = e?.message || 'Could not load the location options for this request type.';
      /* EDITING A DRAFT, this is not just a missing question: without the rule
       * a save writes NULL over the property and the location the resident had
       * already given (see `draftPending`). So it goes into the draft banner,
       * which already refuses the save and carries the "Try again" that sends
       * this effect round once more. A NEW request has nothing to lose yet, so
       * it stays the ordinary error it has always been. */
      if (draftId) setDraftError(`${why.trim().endsWith('.') ? why.trim() : `${why.trim()}.`} Nothing has been saved over your draft, and nothing can be until this loads. Tap “Try again”, or go back and open the draft again from your draft requests.`);
      else setError(why);
    });
    return () => { alive = false; };
    // draftAttempt: the "Try again" button sends this round again as well as
    // the draft itself, because either of them failing blocks the same save.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typeId, draftAttempt]);

  const categories = useMemo(() => {
    const map = new Map<string, string>();
    for (const t of types || []) {
      const id = t.categoryId || t.category || '';
      if (id && !map.has(id)) map.set(id, t.category || 'General');
    }
    return Array.from(map, ([value, label]) => ({ value, label }));
  }, [types]);

  const typeOptions = useMemo(
    () => (types || [])
      .filter((t) => !categoryId || (t.categoryId || t.category) === categoryId)
      /* THE SUFFIX IS NOT DECORATION. The list now holds two kinds of thing, and
         a resident who taps "Water main leak" expecting a form and gets a phone
         number has been surprised by the app. Saying it in the option itself is
         the cheapest honest warning there is, and it reads as help rather than
         as a refusal: the row is in the list precisely because the council has
         an answer for it. */
      .map((t) => ({ value: t.id, label: t.lodgeable === false ? `${t.name} (another authority)` : t.name })),
    [types, categoryId],
  );

  // The chosen type itself, so step 2 can say what is being reported rather than
  // leaving the resident to remember it from the step before.
  const chosenType = useMemo(() => (types || []).find((t) => t.id === typeId) || null, [types, typeId]);
  const chosenTypeCategory = chosenType?.category || null;
  /* The chosen type when it is a REFERRAL rather than something the council
     takes. One derived value rather than `chosenType?.lodgeable === false`
     spelled out at each of the five places that need it — the answer card, the
     continue button, the submit guard, the step-2 heading and the save — because
     four of them agreeing and one not is exactly how a resident ends up lodging
     a water main against the council. */
  const chosenReferral = chosenType && chosenType.lodgeable === false ? chosenType : null;

  /* The rule ONLY when it is this type's rule. Everything the form draws and
   * everything the save sends reads this rather than `locRule`, so a rule left
   * over from a previously chosen type can never describe this one, and the gap
   * before the rule arrives is an empty list rather than the wrong answer. */
  const activeLocRule = locRuleTypeId && locRuleTypeId === typeId ? locRule : null;
  const locationTypes = activeLocRule?.options ?? [];
  const selectedLoc = locationTypes.find((l) => l.code === locationCode);
  const setIntakeVal = (k: string, v: string | null) => setIntake((s) => ({ ...s, [k]: v ?? '' }));

  // When "Linked property" is the location, auto-select the resident's property
  // (their pre-selected one, else the first) so they don't have to tap it again.
  useEffect(() => {
    if (selectedLoc?.input === 'property' && !locProperty && properties.length) {
      const pre = preselectProperty && properties.some((p) => p.propertyId === preselectProperty) ? preselectProperty : properties[0].propertyId;
      setLocProperty(pre);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locationCode, properties]);


  /**
   * "Fill with AI" when NO type has been chosen: read the description and work
   * out the request type, the category, the address and the type's own answers.
   *
   * This is the whole feature, and this screen refused to run it. The button was
   * disabled until a type had been picked, and even once enabled it called
   * ai-extract, which fills in a KNOWN type's fields and cannot classify. So the
   * one screen a resident reaches by tapping "Create a Request" demanded the
   * answer the AI exists to work out, and told them so in grey text under the
   * box: "Choose a type above, then Fill with AI reads your description". A
   * resident who typed "There is a trip hazard outside 9 Poplar Ave, Elizabeth
   * Hills." got nothing back, while ai-create, one endpoint over, resolved that
   * exact sentence to Footpath Maintenance at the full register address.
   *
   * The resident stays on step 1 afterwards rather than being carried forward,
   * because the point is that they can SEE what was chosen, on the review card
   * and in the two pickers below it, and change it if it is wrong. Nothing has
   * been created at this point and nothing will be until they press Submit this
   * request on the step after next.
   */
  const classifyWithAi = async (text: string) => {
    const res = await portal.aiCreate({ text });
    // The address is worth keeping even when the type is not resolved: it is a
    // separate lookup against the register and it can succeed on its own.
    if (res.addressCandidates?.length) setAddrSuggestions(res.addressCandidates.filter(Boolean));
    // Which engine read it, and which build. Appended to every one of the three
    // outcomes below, because "it gave me the wrong answer" is unanswerable
    // without knowing which server answered: this system's commonest false
    // report is a window left open from the previous release.
    const stamp = `${res.engine === 'llm' ? 'AI (Claude)' : 'built-in'}${res.build ? ` · ${res.build}` : ''}`;

    // (a) The words describe something this council does not take online. Say
    // which service it is and what to do, rather than handing back whichever
    // lodgeable type scored next, which is how a bee swarm became a report of
    // overgrown vegetation.
    if (!res.typeId && res.notLodgeableOnline) {
      setAiReading(null);
      setAiNote(null);
      /* WHO LOOKS AFTER IT, when the council has said. The wording splits in
         two because the two situations are not the same news for the resident.
         With an authority named, this is an ANSWER and the sentence leads with
         it. Without one, it is still a dead end and the old wording stands,
         which is the honest thing: the council has told this system nothing
         about who owns the problem, so the app cannot invent it. */
      const authorities = res.notLodgeableOnline.authorities || [];
      setAiReferral({
        typeName: res.notLodgeableOnline.typeName,
        instructions: authorities.length
          ? `From what you have written, this reads as ${res.notLodgeableOnline.typeName}, which the council does not look after. ${res.notLodgeableOnline.instructions} If that is not what you meant, choose a request category and type below and everything you have written will be kept. · ${stamp}`
          : `From what you have written, this reads as ${res.notLodgeableOnline.typeName}, and this council does not take that kind of request through the app. ${res.notLodgeableOnline.instructions} If that is not what you meant, choose a request category and type below and everything you have written will be kept. · ${stamp}`,
        authorities,
      });
      return;
    }
    // (b) It could not place the description. The resident stays exactly where
    // they are, with their words kept, and is told so.
    if (!res.typeId) {
      setAiReading(null);
      setAiReferral(null);
      setAiNote({
        kind: 'error',
        text: `We could not work out from your description which kind of request this is. Please choose a request category and type below, and we will keep everything you have written. · ${stamp}`,
      });
      return;
    }
    // (c) It placed it. Fill the form in and show what it decided.
    setAiReferral(null);
    setCategoryId(res.categoryId ?? null);
    setTypeId(res.typeId);
    // The location kind the server matched. The effect on `typeId` checks it
    // against the kinds this type actually accepts and falls back to the type's
    // own default, so an address can never be forced onto a type that refuses one.
    if (res.locationKind) setLocationCode(res.locationKind);
    if (res.address) setLocText(res.address);
    if (res.description) setDescription(res.description);
    const prefill = Object.entries(res.fields || {}).filter(([, v]) => v != null && String(v).trim() !== '');
    if (prefill.length) setIntake((s) => ({ ...s, ...Object.fromEntries(prefill.map(([k, v]) => [k, String(v)])) }));
    setAiReading({
      typeName: res.typeName || '',
      category: res.category,
      address: res.address,
      engine: res.engine,
      build: res.build,
    });
    setAiNote(null);
  };

  /* ---- A REPORT FROM A PHOTO (build 27) ----------------------------------
     The resident chooses one photo. It is added to the report, and the council
     reads it: what it shows (with the council's AI, when there is one), how
     urgent it looks, and the address from where the photo was taken. The result
     fills the description and the address, and then the ordinary AI reading
     chooses the request type exactly as if the resident had typed it, so every
     rule that applies to a typed report (what can be lodged online, the
     duplicate check, privacy) applies here too. The resident sees all of it and
     changes anything before submitting. */
  const fromPhoto = async () => {
    setError(null); setAiNote(null); setAiReading(null); setAiReferral(null); setPhotoReading(null); setPhotoUsedDevice(false);
    let image: PickedImage | null = null;
    try { image = await pickImage(); } catch (e: any) { setError(e?.message || 'That photo could not be opened.'); return; }
    if (!image) return;
    addPhoto(image);
    setAiBusy(true);
    try {
      const preview = await webReadableCopy(image.uri);
      const r = await portal.photoRead({ image: { dataBase64: image.dataBase64, contentType: image.contentType }, preview: preview ? { dataBase64: preview } : null, gps: image.gps || null });
      setPhotoReading(r);
      if (r.priority) setPriority(r.priority);
      const where = r.location?.label || '';
      const words = (r.description || '').trim();
      const text = words ? (where && !words.toLowerCase().includes(where.toLowerCase()) ? `${words.replace(/[.\s]+$/, '')} at ${where}.` : words) : '';
      if (text) {
        setDescription(text);
        await classifyWithAi(text);
      }
      if (where) { setLocText((cur) => cur || where); }
      /* Build 53 (Changes v16): a photo with no location in it, taken in the last
         twenty minutes, was taken where the resident is standing, so where the
         phone is now is used, and shown for them to check, as Use where I am now
         would. Browsers on iPhone remove a photo's location unless Options,
         Location is turned on when it is chosen. */
      else if (!r.location && locationAvailable() && image.fileTime && Date.now() - image.fileTime < 20 * 60_000) {
        setPhotoUsedDevice(true);
        await useMyLocation();
      }
    } catch (e: any) {
      setError(e?.message || 'The photo could not be read. It has been added to your report; describe the problem in words instead.');
    } finally { setAiBusy(false); }
  };

  const runAi = async () => {
    setPhotoReading(null);
    if (!description.trim()) {
      setErrorField('description');
      /* Say it AND go there. A message about a box the resident then has to
         find is half an answer on a phone. */
      try { descRef.current?.focus?.(); } catch { /* not fatal */ }
      return setError('Tell us what the problem is first — a sentence is enough — then tap “Fill with AI”.');
    }
    setError(null);
    setAiNote(null);
    setAiReading(null);
    setAiReferral(null);
    setAiBusy(true);
    try {
      // No type yet: the AI works out WHICH request this is. A type already
      // chosen is the resident's own decision, so we leave it alone and fill in
      // that type's questions instead of quietly re-classifying underneath them.
      if (!typeId) { await classifyWithAi(description.trim()); return; }
      const res = await portal.aiExtract({ typeId, text: description.trim() });
      setIntake((s) => ({ ...s, ...Object.fromEntries(Object.entries(res.fields || {}).map(([k, v]) => [k, String(v)])) }));
      if (res.address) {
        // Only fall back to "Address" when this request type actually accepts
        // one — a type configured for no location must not be quietly switched
        // to a mode the server will then refuse.
        const addressOk = locationTypes.some((l) => l.code === 'address');
        if (!locationCode && addressOk) setLocationCode('address');
        const code = locationCode || (addressOk ? 'address' : '');
        const inp = locationTypes.find((l) => l.code === code)?.input;
        if ((inp === 'address' || inp === 'street' || inp === 'suburb' || inp === 'asset') && !locText) setLocText(res.address);
      }
      const n = Object.keys(res.fields || {}).length + (res.address ? 1 : 0);
      setAiNote(n
        ? { kind: 'info', text: `${res.engine === 'llm' ? 'AI' : 'Auto'}-filled ${n} field${n > 1 ? 's' : ''}. Please check them before you continue.` }
        : { kind: 'error', text: 'We could not pick anything else out of your description for this request type, so please fill in the questions yourself. Your description has been kept.' });
    } catch (e: any) {
      setError(e?.message || 'Could not read your description. Please try again, or fill the form in yourself.');
    } finally {
      setAiBusy(false);
    }
  };

  const goStep2 = () => {
    setError(null);
    // Names the way forward rather than only the problem: the resident may not
    // know which category a swarm of bees lives under, and the AI will work it
    // out from the words they have already typed.
    if (!typeId) return setError('Choose a request category and type below, or tap “Fill with AI” and we will work them out from your description.');
    /* A REFERRAL HAS NO STEP 2. There is no location to give and no questions to
       answer, because nothing is being lodged: the answer is already on the
       screen above. Said as help rather than as a refusal, and it names the
       thing to change — a resident who picked the wrong row out of the list
       needs to be pointed back at the list, not told they have done something
       wrong. */
    if (chosenReferral) {
      const who = (chosenReferral.referTo || []).map((a) => a.name).join(' or ');
      return setError(
        `${chosenReferral.name} is looked after by ${who || 'another authority'} rather than the council, so there is nothing for the council to take. Their details are above. If you meant something else, change the request type.`);
    }
    setStep(2);
  };

  // Actually lodge the request (called after the duplicate check has cleared).
  const performCreate = async (asDraft: boolean) => {
    const input = selectedLoc?.input;
    setBusy(asDraft ? 'draft' : 'submit');
    try {
      const intakeData = Object.fromEntries(Object.entries(intake).filter(([, v]) => String(v).trim() !== ''));
      const res = await portal.createServiceRequest({
        id: draftId,                 // update the same draft when editing one
        typeId: typeId!,
        description: description.trim() || undefined,
        propertyId: input === 'property' ? locProperty : undefined,
        location: input && input !== 'property' && input !== 'none' ? locText.trim() || undefined : undefined,
        locationKind: locationCode || undefined,
        /* Sent even when it is EMPTY, as long as this request type has intake
           questions at all. Omitting it told the server "I am not mentioning
           the answers", and the server preserved the ones already stored, so a
           resident who cleared a wrong number plate watched it come back and
           lodged the request carrying data they had deleted. An empty object is
           the instruction; `undefined` is the absence. */
        intakeData: fields.length ? intakeData : undefined,
        isDraft: asDraft,
        priority: priority || undefined,
        /* `images` in the resident's own order, and `image` left behind on
           purpose. The resident app is a PWA and a service worker can serve a
           cached bundle for days, so the server still accepts the single-photo
           field; sending both from here would store the first photograph twice. */
        images: photos.map((ph) => ({ dataBase64: ph.dataBase64, contentType: ph.contentType, filename: ph.filename, thumbBase64: ph.thumbBase64 })),
        /* Sent only when the resident pressed the button and SAW what it found.
           A position captured and submitted without being shown would be a
           coordinate nobody checked, which is the one kind this product refuses
           to record: see the provenance note on migration 0309. */
        latitude: place?.latitude ?? null,
        longitude: place?.longitude ?? null,
        locationAccuracyM: place?.accuracyMetres ?? null,
        /* Build 33 (item 19): whether the point is a pin the resident placed, and
           the property it was matched to and they saw. */
        locationSource: place?.fromMap ? 'map' : undefined,
        pointPropertyId: input !== 'property' ? place?.property?.id : undefined,
      });
      /* THE DEVICE COPY GOES, AND IT GOES ON BOTH ENDINGS. A resident must
         never be shown the ghost of a report they have already sent — and a
         draft saved to the SERVER is no longer half-finished on this phone
         either: the council holds it, it is in their draft requests, and
         leaving a second copy here means the next visit restores an older
         version over the one they just saved. */
      forgetLocalDraft();
      // A saved draft goes quietly back to where they were — they have not
      // finished, so there is nothing to congratulate them on. A LODGED request
      // earns the confirmation screen and its reference number, exactly as the
      // councillor wizard does.
      if (asDraft) navigation.goBack();
      else setDone({ reference: res.referenceNumber, id: res.id });
    } catch (e: any) {
      setError(e?.message || 'Could not submit your request.');
    } finally {
      setBusy(null);
    }
  };

  // Add the resident's report to an existing open request instead of duplicating.
  const addToExisting = async (id: string) => {
    setBusy('submit'); setError(null);
    try {
      const input = selectedLoc?.input;
      const r = await portal.corroborate(id, {
        typeId: typeId!,
        propertyId: input === 'property' ? locProperty : undefined,
        location: input && input !== 'property' && input !== 'none' ? (locText.trim() || undefined) : undefined,
      });
      // This used to set a notice and call navigation.goBack() in the same tick,
      // so the sentence never reached the screen — the resident tapped "Link my
      // report", the wizard closed, and nothing anywhere said their report had
      // been counted. The acknowledgement now lands on the confirmation screen,
      // where it stays until they dismiss it.
      setDup(null);
      // Their report has been counted, so there is nothing half-finished left
      // on the device either.
      forgetLocalDraft();
      setDone({ linkedTo: r.referenceNumber, reference: r.referenceNumber, id: r.requestId, reports: r.reports });
    } catch (e: any) {
      setError(e?.message || 'Could not add your report.');
    } finally { setBusy(null); }
  };

  const submit = async (asDraft: boolean) => {
    setError(null); setDup(null);
    // Belt and braces behind the disabled footer buttons. See `draftPending`:
    // saving before the draft has arrived writes blanks over it.
    if (draftPending) {
      return setError(draftError
        ? 'This draft has not loaded, so saving now would wipe what you have already saved. Tap “Try again” above to load it first.'
        : 'This draft is still loading. Please wait a moment, then try again.');
    }
    if (!typeId) { setStep(1); return setError('Choose a request category and type.'); }
    /* The second half of the referral guard, and it is not redundant with the
       one in `goStep2`. A resident can reach this with a referral type chosen by
       editing a draft saved before the council changed the type, or by changing
       the type on step 1 after having already been to step 2. The server refuses
       it too — the type is not public, so lodgement is impossible — but it does
       so with the generic catalogue message, and the useful sentence is this
       one, with the authority's name in it. */
    if (chosenReferral) {
      setStep(1);
      const who = (chosenReferral.referTo || []).map((a) => a.name).join(' or ');
      return setError(
        `${chosenReferral.name} is looked after by ${who || 'another authority'} rather than the council, so this cannot be lodged here. Their details are on the first step.`);
    }
    // Only insist on a location kind when this type offers a real choice: a
    // type that accepts none has exactly one option and it is already selected.
    if (!asDraft && !locationCode && locationTypes.length > 1) return setError('Choose a location type.');
    const input = selectedLoc?.input;
    if (!asDraft && input === 'property' && !locProperty) return setError('Choose which of your properties this is about.');
    if (!asDraft && (input === 'address' || input === 'street' || input === 'suburb' || input === 'asset') && !locText.trim()) { setErrorField('location'); return setError('Enter the location.'); }
    // The type's own questions. The server refuses an incomplete request, but
    // it should never be the thing that tells a resident they have missed a
    // box they can see on the screen in front of them.
    if (!asDraft) {
      const missingF = fields.filter((f) => f.isRequired && !String(intake[f.fieldKey] || '').trim());
      setMissingKeys(missingF.map((f) => f.fieldKey));
      const missing = missingF.map((f) => f.label);
      if (missing.length) return setError(`Please complete: ${missing.join(', ')}`);
    }

    // Before lodging (not for drafts), check whether the same issue is already
    // reported at this location — so residents add to it instead of duplicating.
    // The prompt is shown IN-SCREEN (not a native Alert, which is unreliable on web).
    if (!asDraft) {
      setBusy('submit');
      let found: { count: number; matches: any[] } | null = null;
      try {
        found = await portal.checkDuplicates({
          typeId,
          propertyId: input === 'property' ? locProperty : undefined,
          location: input && input !== 'property' && input !== 'none' ? locText.trim() || undefined : undefined,
        });
      } catch { found = null; }
      setBusy(null);
      if (found && found.count > 0) { setDup(found); return; }
    }
    performCreate(asDraft);
  };

  // The failed-draft notice and the way to act on it, shown on whichever step
  // the resident is looking at: a draft opens on step 1, and the buttons this
  // failure disables are on step 2, so the explanation has to travel with them.
  const draftBanner = draftError ? (
    <>
      <Banner kind="error">{draftError}</Banner>
      <Button title="Try again" variant="ghost" onPress={() => setDraftAttempt((n) => n + 1)} style={styles.bottom3} />
    </>
  ) : null;

  // ---------- Confirmation ----------
  // Deliberately the same ending as the councillor wizard: a tick, the
  // reference number in a box the resident can read back over the phone, what
  // happens next, and a way on. Both endings arrive here — a request lodged,
  // and a report linked to somebody else's — because both are things that
  // happened and neither used to be acknowledged at all.
  if (done) {
    const linked = !!done.linkedTo;
    return (
      <Screen title={linked ? 'Report added' : 'Request submitted'}>
        <View style={styles.doneWrap}>
          <View style={styles.doneIcon}>
            <Ionicons name={linked ? 'link' : 'checkmark'} size={34} color={tint.green.fg} />
          </View>
          <Text style={styles.doneTitle}>
            {linked ? 'Thanks — your report has been added' : 'Your request has been submitted'}
          </Text>
          {!!done.reference && (
            <View style={styles.refBox}>
              <Text style={styles.refLabel}>REFERENCE</Text>
              <Text style={styles.refValue}>{done.reference}</Text>
            </View>
          )}
          <Text style={styles.doneBody}>
            {linked
              ? `The council now knows this is affecting more than one person${done.reports ? ` — ${done.reports} ${done.reports === 1 ? 'person has' : 'people have'} reported it` : ''}. You’ll find it under Service Requests marked “linked”, and you can follow it there.`
              : 'A confirmation has been sent to your email address. You can follow progress, and add anything further, from Service Requests.'}
          </Text>
          <Button title="Done" onPress={() => navigation.goBack()} />
          {!linked && (
            <>
              <View style={styles.spacer2} />
              <Button
                title="Report something else"
                variant="ghost"
                // The same reset "Start again" uses, so there is one definition
                // of what an empty form is — and it clears the device copy as
                // well, which matters most here: the request they have just
                // lodged must not be waiting for them as a restored draft.
                onPress={() => { setDone(null); startAgain(); }}
              />
            </>
          )}
        </View>
      </Screen>
    );
  }

  if (types === null) {
    return (
      <Screen title="Describe your request" scroll={false}>
        <Loading label="Loading…" />
      </Screen>
    );
  }

  // ---------- Step 1: describe it, check what we made of it, then the type ----
  //
  // The description comes FIRST and the pickers follow it, which is the reverse
  // of how this screen used to read. That is the journey the resident is
  // actually on: say what is wrong in your own words, see what we made of it,
  // correct us. Putting two dropdowns of council vocabulary above the box is
  // asking a resident to do the classifying before the classifier has been given
  // a chance, and a resident who does not know whether a swarm of bees is
  // "Animals" or "Parks & Reserves" is stuck on the first control on the page.
  if (step === 1) {
    const pickers = (
      <>
        <View style={styles.spacer4} />
        <FieldLabel required>Request Category</FieldLabel>
        {/* Clearing the AI's note and review card when the resident overrides its
            pick: "We think this is Footpath Maintenance" left standing above a
            type they have just changed is the screen telling them something
            untrue. */}
        <Select title="Request Category" value={categoryId} options={categories} onChange={(v) => { setCategoryId(v); setTypeId(null); setAiNote(null); setAiReading(null); }} placeholder="Choose a category" />

        <View style={styles.spacer3} />
        <FieldLabel required>Request Type</FieldLabel>
        <Select title="Request Type" value={typeId} options={typeOptions} onChange={(v) => { setTypeId(v); setAiNote(null); setAiReading(null); }} placeholder={categoryId ? 'Choose a type' : 'Choose a category first'} />
      </>
    );
    return (
      <Screen footerNote={<Banner kind="error" nativeID={ERROR_ID}>{error}</Banner>}
        /* ONE FORM FOR BOTH DOORS (9 November testing list): "Create a Request"
           is now the same form as "Describe it and we'll sort it", description
           first with the category and type beneath it. Only the cursor differs:
           it starts in the box for the Describe door. */
        title="Describe your request"
        footer={
          <View style={styles.rowGap}>
            <Button title="Cancel" variant="ghost" onPress={() => navigation.goBack()} style={styles.fill} />
            {/* Named for what it does: it moves on to the location step. The
                button that creates the request is on the step after this one and
                says so. */}
            <Button title="Continue" onPress={goStep2} style={styles.flex1_4} />
          </View>
        }
      >
        {draftBanner}
        {/* What was brought back from the device, and the way to refuse it.
            The sentence is in the shared Banner — already on the screen, and
            already a live region, so it is spoken when it arrives rather than
            appearing silently (WCAG 4.1.3) — and the two controls are beneath
            it. "Start again" is the escape: a resident who has come back to
            report something ELSE must not have to delete somebody's old words
            one box at a time. Dismissing keeps everything and only puts the
            notice away. */}
        <Banner kind="info">{restoredNote}</Banner>
        {!!restoredNote && (
          <View style={styles.rowGapBottom}>
            <Button title="Start again" variant="ghost" onPress={startAgain} style={styles.fill} />
            <Button title="Keep it" variant="ghost" onPress={() => setRestoredNote(null)} style={styles.fill} />
          </View>
        )}
        <StepDots step={1} />

        {/* Says the two things a resident needs to know before they start: that
            they can write in their own words, and that nothing is lodged until
            they say so. The second half is the promise this screen broke. */}
        {/* The AI panel belongs to "Describe it and we'll sort it". On "Create a
            Request" (crm-2026-11-06a) the resident has chosen the ordinary form,
            so the page says so and the AI stays a small optional button beside
            the description, rather than both buttons opening what looked like
            the same AI page. */}
        {(
          <View style={styles.hero}>
            <View style={styles.heroBadge}><Ionicons name="sparkles" size={20} color={colors.brand} /></View>
            <Text style={styles.heroText}>
              Describe the issue in your own words and we will work out the request type, the location and the rest. You can change anything we get wrong, and nothing is sent to the council until you press “Submit this request”.
            </Text>
          </View>
        )}

        {/* Describe the issue in plain words and let the AI do the rest. With no
            type chosen it works out WHICH request this is; with one chosen it
            fills in that type's own questions. Either way the only thing it
            needs is a description, so that is the only thing it waits for. */}
        <View style={styles.descHead}>
          <FieldLabel required>Describe the issue</FieldLabel>
          <Pressable
            accessibilityRole="button"
            // Named for what it will actually do with the form as it stands, so
            // a screen-reader user is not offered one promise and given another.
            accessibilityLabel={typeId ? 'Fill this request type’s questions with AI' : 'Work out the request type with AI'}
            accessibilityHint="Reads the description below and completes the form. Nothing is submitted. You can change anything afterwards."
            // aria-* by hand, as everywhere else: accessibilityState reaches
            // nothing on the web build, and "Reading…" is a state a screen
            // reader has to be told about rather than shown (WCAG 4.1.2).
            /* NOT disabled on an empty box, and not dimmed for one either.
               It used to be both, which is how the one feature this screen is
               built around came to look unavailable until you had already done
               the thing it was there to help with. A resident reading a greyed
               chip concludes the council has not turned it on.
               `runAi` already answers an empty box properly - it says what to
               type and marks the field - so the press is now allowed to happen
               and the field is focused. Only the in-flight state disables it,
               which is a real reason. */
            accessibilityState={{ disabled: aiBusy, busy: aiBusy }}
            aria-disabled={aiBusy ? true : undefined}
            aria-busy={aiBusy ? true : undefined}
            style={[styles.aiBtn, aiBusy && styles.pressFaded]}
            onPress={runAi}
            disabled={aiBusy}
          >
            <Ionicons name="sparkles" size={14} color={colors.onBrand} />
            <Text style={styles.aiBtnText}>{aiBusy ? 'Reading…' : 'Fill with AI'}</Text>
          </Pressable>
        </View>
        {/* Build 27: report it from a photo instead of typing. */}
        {!typeId && (
          <Pressable accessibilityRole="button" accessibilityLabel="Report from a photo"
            accessibilityHint="Choose a photo of the problem. We read what it shows, how urgent it looks and where it was taken, and fill in the form for you to check."
            accessibilityState={{ disabled: aiBusy, busy: aiBusy }} aria-disabled={aiBusy ? true : undefined}
            style={[styles.photoBtn, aiBusy && styles.pressFaded]} onPress={fromPhoto} disabled={aiBusy}>
            <Ionicons name="camera" size={16} color={colors.brand} />
            <Text style={styles.photoBtnText}>{aiBusy ? 'Reading the photo…' : 'Report from a photo'}</Text>
          </Pressable>
        )}
        {/* WHAT THE PHOTO GAVE, RIGHT HERE (build 28, 20 November: "the
            description of the photo should appear directly under Report from a
            photo so the user doesn't have to scroll"). Everything read from the
            photo is in this one card: the problem, what it shows, how urgent it
            looks and where it is, and what to do about anything it could not
            tell. */}
        {!!photoReading && (
          <View style={styles.photoCard} accessibilityLiveRegion="polite">
            <Text style={styles.reviewTitle}>What we found in your photo</Text>
            {aiReading
              ? <ReviewRow label="Problem" value={`${aiReading.typeName}${aiReading.category ? ` (${aiReading.category})` : ''}`} />
              : <Text style={styles.reviewBody}>{photoReading.engine === 'llm' ? 'We could not match the photo to one of the council\'s request types, so choose the type below.' : (photoReading.aiNote || 'Choose the request type below.')}</Text>}
            {!!photoReading.description && <ReviewRow label="What it shows" value={photoReading.description} />}
            {!!photoReading.priority && <ReviewRow label="Urgency" value={({ low: 'Low', normal: 'Normal', high: 'High', urgent: 'Urgent' } as any)[photoReading.priority] + (photoReading.isHazard ? ', looks like a safety hazard' : '')} />}
            {photoReading.location ? (
              <>
                <ReviewRow label="Where" value={photoReading.location.label} />
                <Text style={styles.reviewBody}>{(photoReading.location as any).propertyId
                  ? `The nearest property to where the photo was taken${photoReading.location.distanceM != null && photoReading.location.distanceM > 25 ? ` (about ${Math.round(photoReading.location.distanceM)} m away)` : ''}.`
                  : (photoReading.locationNote || 'Where the photo was taken. Check it before you submit.')}</Text>
              </>
            ) : place ? (
              <>
                {photoUsedDevice && <Text style={styles.reviewBody}>Your photo does not say where it was taken, but you took it just now, so this is where your phone is. Check it, and change it if the problem is somewhere else.</Text>}
                <ReviewRow label="Where" value={place.summary} />
              </>
            ) : (
              <>
                <Text style={styles.reviewBody}>Your photo does not say where it was taken. On an iPhone, when you choose the photo, tap Options at the top and turn on Location. If you are at the problem now, we can use where you are instead.</Text>
                {locationAvailable() && <Button title={placing ? 'Finding you…' : 'Use where I am now'} variant="ghost" busy={placing} onPress={useMyLocation} style={styles.top2} accessibilityLabel="Use where I am now as the location of the problem" />}
              </>
            )}
            <Text style={styles.reviewStamp}>Check these below and change anything that is wrong. Nothing is sent until you press Submit.</Text>
          </View>
        )}
        <TextInput
          ref={descRef}
          /* The cursor starts here for somebody who came in through the
             "Describe it and we'll sort it" door.
             `autoFocus` rather than a focus() call on a timer, and the
             difference matters: NOTHING IN THIS SCREEN MAY WAIT ON A CLOCK.
             The rule exists because a delay was once used as a fix for a race
             in saving a draft, which passes on a developer's laptop and loses
             the resident's address on a council's 4G. A first draft of this
             used a 250ms timer, for focus rather than for correctness, and
             db/residentmoduletest.js refused it - rightly, because a ban that
             admits "but only when it does not matter" is a ban nobody can
             check. This is declarative and has no clock in it.
             Never on a draft being edited: stealing focus from somebody who
             came back to finish a saved request is the opposite of helpful. */
          autoFocus={startWithAi}
          value={description}
          onChangeText={setDescription}
          placeholder="e.g. There is a trip hazard outside 9 Poplar Ave, Elizabeth Hills."
          placeholderTextColor={colors.textDim}
          accessibilityLabel="Describe the issue"
          aria-required
          aria-invalid={errorField === 'description' ? true : undefined}
          aria-describedby={errorField === 'description' ? ERROR_ID : undefined}
          multiline
          style={[styles.textarea, errorField === 'description' && styles.invalid]}
        />
        {/* DIRECTLY UNDER THE BOX, ABOVE "YOUR PRIVACY". The council asked for
            the tip to sit with the description it is about, not below the
            privacy note where it read as part of that.
            The old hint here read "Choose a type above, then Fill with AI reads
            your description and completes the rest." It described the bug: it
            asked the resident for the very thing the AI is there to work out. */}
        {!aiNote && !aiReading && (
          <Text style={styles.aiHint}>
            {typeId
              ? 'Tap “Fill with AI” and we will answer what we can of this request type’s questions.'
              /* THIS USED TO REPEAT THE HERO, ALMOST WORD FOR WORD. Both said
                 "we will read your description and work out the request type,
                 the location and the rest, and you can change anything we get
                 wrong" — twenty-eight words restating forty, two fields apart,
                 on a screen whose whole job is to get one sentence out of a
                 resident. Saying a thing twice does not make it twice as clear;
                 it makes the screen twice as long and teaches people to skip
                 the grey text. The hero keeps the promise, in full. This is now
                 only the label for the button beside it. */
              : 'Tap “Fill with AI” and we will fill in the rest for you.'}
          </Text>
        )}
        {/* CRM-04: the council's own answers, before a resident lodges. A
            missed-bin article on bin day saves a request nobody needed. */}
        <HelpSuggestions typeId={typeId} text={description} onOpen={(id) => navigation.navigate('HelpArticle', { id })} />
        <CollectionNotice context="request" />
        {/* Unconditional, like every other Banner in this app: the region has
            to be on the screen before the AI answers, or there is nothing for a
            screen reader to have been watching when the answer lands. */}
        <Banner kind={aiNote?.kind || 'info'}>{aiNote?.text}</Banner>

        {/*
          THE REVIEW. What the AI decided, in words, before anything exists.

          This card is the whole fix for the second reported defect. Its
          contents used to travel to the next screen in a route parameter and be
          drawn nowhere: the resident was told "we filled this in from your
          description, please check the details" on a step that did not show the
          request type, and the request type was the only thing that had been
          decided. Everything named here has a control immediately below it that
          changes it, and the address is repeated on the next step where it can
          be edited.
        */}
        {!!aiReading && !photoReading && (
          <View style={styles.reviewCard} accessibilityLiveRegion="polite">
            <Text style={styles.reviewTitle}>Please check what we understood</Text>
            <ReviewRow label="Request type" value={aiReading.typeName} />
            {!!aiReading.category && <ReviewRow label="Category" value={aiReading.category} />}
            {!!aiReading.address && <ReviewRow label="Location" value={aiReading.address} />}

            <Text style={styles.reviewBody}>
              Nothing has been sent to the council yet. If any of this is wrong, change the category and type below,
              then continue and check the location.
            </Text>
            <Text style={styles.reviewStamp}>
              Read by {aiReading.engine === 'llm' ? 'AI (Claude)' : 'the built-in matcher'}
              {aiReading.build ? ` · build ${aiReading.build}` : ''}
            </Text>
          </View>
        )}


        {/* The council's own path for a request it does not take online, kept on
            screen next to the pickers so the resident can act on it or overrule
            it. See `aiReferral`. */}
        {!!aiReferral && (aiReferral.authorities.length
          /* WITH AN AUTHORITY NAMED this is no longer a dead end, so it stops
             looking like one: the amber warning card is replaced by the answer
             itself, headed with who to ring. Same component as the one the
             resident reaches by picking the type out of the list, so the two
             routes to the same question cannot tell them different things. */
          ? (
            <AuthorityAnswer
              typeName={aiReferral.typeName}
              lead={aiReferral.instructions}
              authorities={aiReferral.authorities}
            />
          )
          // Still a dead end when the council has named nobody, so it is
          // announced rather than left to be noticed (WCAG 4.1.3 Status
          // Messages, AA), the same way an error Banner is.
          : (
            <View style={styles.referCard} accessibilityRole="alert" accessibilityLiveRegion="assertive">
              <Text style={styles.referTitle}>{aiReferral.typeName} is not taken online</Text>
              <Text style={styles.referBody}>{aiReferral.instructions}</Text>
            </View>
          )
        )}

        {/* ===== THE RESIDENT FOUND IT THEMSELVES =============================
            They scrolled the list, picked "Water main leak", and the council has
            said who looks after it. No form opens, because there is nothing for
            the council to take — what opens is the answer.

            Drawn here, above the pickers' own section, rather than replacing the
            whole screen: the resident can still change the type if they picked
            the wrong one, and the description they may already have typed is
            kept. A screen that cleared itself on a mis-tap would punish them for
            exploring the list, which is the thing this feature wants them to do. */}
        {!!chosenReferral && (
          <AuthorityAnswer
            typeName={chosenReferral.name}
            lead={chosenReferral.instructions || null}
            authorities={chosenReferral.referTo || []}
          />
        )}

        {/* The two doors now open the screen two ways (the November testing
            list): "Describe it and we'll sort it" starts with the description,
            "Create a Request" starts with the category and type, as a form. */}
        {pickers}

        {/* ================== THE PHOTOGRAPH ================================
            This asked "Upload Photo: Yes / No" and then, on Yes, offered one
            button that opened the PHOTO LIBRARY. So the resident standing over
            the pothole answered a question about their intentions, and was then
            shown their own holiday photographs with "Take Photo" buried inside
            somebody else's picker — for a product whose flagship journey is
            photographing a defect.

            The Yes/No is gone, because it was a tap that decided nothing: not
            attaching a photo is what happens if you attach no photo. What is
            here instead is the camera, as the primary button, with the library
            beside it for the report written up at the kitchen table that
            evening. Where the camera cannot honestly be offered — a desktop
            browser, where the file input's `capture` attribute is ignored — the
            library is the single button under a name that is true. See
            components/PhotoChooser.tsx and util/image.ts. */}
        <View style={styles.spacer4} />
        <FieldLabel>{photos.length ? `Photos (${photos.length} of ${MAX_PHOTOS})` : 'Add photos'}</FieldLabel>
        <Text style={styles.aiHint}>
          Optional, up to {MAX_PHOTOS}. A close-up and a wider shot showing where it is help the most.
        </Text>
        {/* Said only once a photo is attached, and said as a benefit rather than
            as a permission notice. A phone writes the place into the picture when
            it is taken, so this usually means the resident does not have to type
            an address at all. It IS their own position, so they are told it is
            being used and they confirm it on the next step rather than finding
            out afterwards. */}
        {photos.length > 0 && (
          <Text style={styles.aiHint}>
            If your phone saved where a photo was taken, we will use it to place your report, and you can check it
            on the next step.
          </Text>
        )}
        <View style={styles.spacer2} />
        {photos.length > 0 && (
          <Card>
            {/* One row per photograph, numbered, because the order is the
                resident's own explanation of the problem and a grid of
                identical thumbnails does not say which one leads. */}
            {photos.map((ph, i) => (
              <View
                key={`${ph.filename || 'photo'}-${i}`}
                style={styles.rowCentredGap}
              >
                <Image source={{ uri: ph.uri }} style={styles.previewSmall} resizeMode="cover" />
                <View style={styles.fill}>
                  <Text style={styles.photoIndex}>{i === 0 ? 'First photo' : `Photo ${i + 1}`}</Text>
                  <Button
                    title="Remove"
                    variant="ghost"
                    accessibilityLabel={`Remove photo ${i + 1} of ${photos.length}`}
                    onPress={() => { setPhotos((prev) => prev.filter((_, at) => at !== i)); setPhotoNote(null); }}
                  />
                </View>
              </View>
            ))}
            {photos.length < MAX_PHOTOS ? (
              <PhotoChooser compact onPicked={addPhoto} onError={setError} onNote={setPhotoNote} />
            ) : (
              <Text style={styles.aiHint}>
                That is the most we can send with one report. If you need to show more, lodge this one and then add
                them to it.
              </Text>
            )}
          </Card>
        )}
        {photos.length === 0 && (
          <PhotoChooser onPicked={addPhoto} onError={setError} onNote={setPhotoNote} />
        )}
        {/* Unconditional, for the same reason as every other Banner here: the
            sentence explaining a fall back to the library after a camera
            refusal has to land in a region assistive technology was already
            watching. */}
        <View style={styles.spacer2} />
        <Banner kind="info">{photoNote}</Banner>
      </Screen>
    );
  }

  // ---------- Step 2: a dead end, caught before the form is drawn ------------
  // This request type is about a property on the resident's account, and they
  // have none linked — so there is nothing to choose, and the server refuses
  // the lodgement without one. The screen used to draw the whole form with the
  // flat line "You have no linked properties." above it, let the resident fill
  // it in, and only then refuse at Submit with no way forward.
  //
  // Direct Debit and Hardship handle exactly this situation properly, and this
  // follows them: replace the form with the explanation AND the way out. The
  // "Add a property" button is module-gated for the same reason theirs are —
  // a council with My Properties switched off has closed that door, and
  // offering it would send the resident to a screen they cannot use.
  if (selectedLoc?.input === 'property' && properties.length === 0 && locationTypes.length <= 1) {
    return (
      <Screen
        title="Check and submit"
        footer={<Button title="Back" variant="ghost" onPress={() => { setError(null); setStep(1); }} />}
      >
        <Banner kind="error" nativeID={ERROR_ID}>{error}</Banner>
        {draftBanner}
        <EmptyState
          icon={<Ionicons name="home-outline" size={44} color={colors.brandLight} />}
          title="No properties linked yet"
          body="This kind of request is about one of your own properties, and we can’t see one linked to you. Add your property and the council will confirm it — then you can lodge this. If it’s urgent, please contact the council and they’ll take the details."
        />
        {isModuleOn('properties') && (
          <Button title="Add a property" onPress={() => navigation.navigate('AddProperty')} style={styles.top3} />
        )}
        <Button title="Choose a different request type" variant="ghost" onPress={() => { setError(null); setStep(1); }} style={styles.top2} />
        {/* The empty state above ends "if it's urgent, please contact the
            council and they'll take the details" — and until now that was a
            full stop, on a screen that had just refused the resident. */}
        <ContactCouncilButton />
      </Screen>
    );
  }

  // ---------- Step 2: location + information ----------
  return (
    <Screen footerNote={<Banner kind="error" nativeID={ERROR_ID}>{error}</Banner>}
      scrollToEndOn={dup && dup.count > 0 ? dup : undefined}
      title="Check and submit"
      footer={
        <View style={styles.rowGap}>
          <Button title="Back" variant="ghost" onPress={() => { setError(null); setStep(1); }} style={styles.fill} />
          {/*
            "Submit this request", not "Submit". The word on its own is what a
            resident presses on a two-step form believing it moves them along,
            and on the AI journey this screen was the FIRST one she saw: she
            pressed Continue on the description, landed here, and the one
            obvious button lodged a request whose type she had never been shown.
            A control that creates a record says that it creates the record.

            Disabled until the draft being edited has actually loaded (see
            `draftPending`). Submitting a form that failed to fill itself in
            would overwrite the saved draft with blanks.
          */}
          <Button title="Submit this request" onPress={() => submit(false)} busy={busy === 'submit'} disabled={draftPending} style={styles.flex1_6} />
        </View>
      }
    >
      {draftBanner}

      <StepDots step={2} />

      {/*
        WHAT IS ABOUT TO BE LODGED, on the step that lodges it.

        This step asks about location and about the request type's own questions,
        and it never once named the request type. That was survivable while the
        only way to reach it was through the picker on step 1, and it stopped
        being survivable the moment the AI journey opened the form here: the
        resident read "please check the details", checked everything on the
        screen, pressed the primary button, and lodged Overgrown Vegetation on
        Council Land for a report about bees. The type is now the first thing on
        the step, in words, with the way back to change it beside it.
      */}
      <View style={styles.summaryCard}>
        <View style={styles.fill}>
          <Text style={styles.summaryLabel}>YOU ARE REPORTING</Text>
          <Text style={styles.summaryType}>{chosenType?.name || 'A request type has not been chosen'}</Text>
          {!!chosenTypeCategory && <Text style={styles.summaryMeta}>{chosenTypeCategory}</Text>}
        </View>
        {/* "Change type" rather than "Change": the Button component announces
            its title as its accessible name, and a screen-reader user landing on
            a control called "Change" is not told what it changes (WCAG 2.4.6,
            Headings and Labels). */}
        <Button title="Change type" variant="ghost" onPress={() => { setError(null); setStep(1); }} />
      </View>

      {/* The location kinds this REQUEST TYPE accepts, as the server states
          them — not the council's whole list. A type that requires a location
          no longer offers "No Location" (which was refused at submit, after the
          form had been filled in), and a type that wants none — a general
          enquiry — no longer asks a question with one possible answer. */}
      {locationTypes.length > 1 ? (
        <>
          <FieldLabel required={activeLocRule?.required !== false}>Location Type</FieldLabel>
          <Select
            title="Location Type"
            value={locationCode}
            options={locationTypes.map((l) => ({ value: l.code, label: l.label }))}
            onChange={(v) => { setLocationCode(v); setLocText(''); setLocProperty(null); }}
            placeholder="Choose a location type"
          />
        </>
      ) : activeLocRule && selectedLoc?.input === 'none' ? (
        <Text style={styles.dim}>This request type doesn’t need a location.</Text>
      ) : null}

      {selectedLoc?.input === 'property' && (
        <View style={styles.propWrap} accessibilityRole="radiogroup" accessibilityLabel="Which of your properties is this about?">
          {/* Reached only when this type ALSO accepts another kind of location
              (the property-only case is handled above, before the form is
              drawn). Name the way forward rather than stating the problem: the
              Location Type dropdown is right there. */}
          {properties.length === 0 && (
            <Text style={styles.dim}>
              You have no properties linked yet. Choose a different location type above — an address works just as well —
              or add your property from My Properties and the council will link it.
            </Text>
          )}
          {/* One property is chosen out of the list, and which one was carried
              by the chip's fill colour alone (WCAG 1.4.1), with nothing in the
              accessibility tree (WCAG 4.1.2). */}
          {properties.map((p) => {
            const on = locProperty === p.propertyId;
            return (
              <Pressable accessibilityRole="radio" accessibilityLabel={p.address} accessibilityState={{ checked: on }} aria-checked={on} key={p.propertyId} onPress={() => setLocProperty(p.propertyId)} style={[styles.propChip, on && styles.propChipOn]}>
                <Ionicons name="home-outline" size={14} color={on ? colors.onBrand : colors.brand} />
                <Text style={[styles.propText, on && styles.onBrand]} numberOfLines={1}>{p.address}</Text>
              </Pressable>
            );
          })}
        </View>
      )}
      {(selectedLoc?.input === 'address' || selectedLoc?.input === 'street' || selectedLoc?.input === 'suburb' || selectedLoc?.input === 'asset') && (
        <>
          {/* ---- Where the problem is, without typing --------------------
              Offered only where it can honestly work: the button is drawn from
              `locationAvailable()`, the same principle as the camera button in
              PhotoChooser. A control that cannot do what it says is worse than
              no control.

              What it finds is CONFIRMED, never applied silently. The position is
              where the phone is, which is not always where the problem is, and
              the one person who can tell the difference is standing there. */}
          {(
            <View style={styles.top2}>
              {locationAvailable() && <Button
                title={placing ? 'Finding you…' : 'Use my location'}
                variant="ghost"
                busy={placing}
                onPress={useMyLocation}
                accessibilityLabel="Use my location to fill in where the problem is"
              />}
              {/* Build 33 (item 19): put a pin on the map instead. */}
              {!mapStart && <Button
                title="Pick the spot on a map"
                variant="ghost"
                onPress={openMap}
                style={styles.top2}
                accessibilityLabel="Pick where the problem is on a map"
              />}
              {mapStart && <MapPicker start={mapStart} onConfirm={usePin} onCancel={() => setMapStart(null)} />}
              {place && (
                <View style={styles.placeCard}>
                  <Text style={styles.placeHead}>{place.summary}</Text>
                  {/* The accuracy is said out loud whenever it is poor enough to
                      matter. A fix the device itself calls 500 m rough is not a
                      place to send a crew, and the resident is the only one who
                      can say "no, it is the drain at the corner". */}
                  {place.accuracyMetres != null && place.accuracyMetres > 50 && (
                    <Text style={styles.dim}>
                      Your phone says this could be out by about {Math.round(place.accuracyMetres)} m, so please
                      check it or describe the spot below.
                    </Text>
                  )}
                  {place.property && (
                    <Text style={styles.dim}>
                      We have filled in the address below. Change it if the problem is somewhere else.
                    </Text>
                  )}
                </View>
              )}
            </View>
          )}
          {/* Unconditional, like every other Banner on this screen: a sentence
              created at the same moment as the region that holds it is a
              sentence assistive technology never announces (WCAG 4.1.3). */}
          <View style={styles.spacer2} />
          <Banner kind="info">{placeNote}</Banner>
          {/* This box has no visible caption at all: its only name was the
              placeholder, and a placeholder is gone the moment the resident
              types, so from then on it announced as "edit" and whatever they
              had entered (WCAG 4.1.2 / 3.3.2, Level A). The name says the same
              words the placeholder does, so nothing heard contradicts what is
              read. */}
          <TextInput
            accessibilityLabel={
              selectedLoc.input === 'street' ? 'Street name' :
              selectedLoc.input === 'suburb' ? 'Suburb or town centre' :
              selectedLoc.input === 'asset' ? 'Which park, reserve or council asset?' :
              'Street address'
            }
            aria-required
            aria-invalid={errorField === 'location' ? true : undefined}
            aria-describedby={errorField === 'location' ? ERROR_ID : undefined}
            value={locText}
            onChangeText={setLocText}
            placeholder={
              selectedLoc.input === 'street' ? 'Street name' :
              selectedLoc.input === 'suburb' ? 'Suburb or town centre' :
              selectedLoc.input === 'asset' ? 'Which park, reserve or council asset?' :
              'Street address'
            }
            placeholderTextColor={colors.textDim}
            style={[styles.input, styles.top2, errorField === 'location' && styles.invalid]}
          />
          {selectedLoc.input === 'address' && addrLive.length > 0 && (
            <View style={styles.addrWrap} accessibilityRole="list" accessibilityLabel="Addresses in the council area">
              <Text style={styles.addrHint}>Choose the address:</Text>
              {addrLive.map((a) => (
                <Pressable accessibilityRole="button" accessibilityLabel={a} key={`live-${a}`} onPress={() => { setAddrChosen(a); setLocText(a); setAddrLive([]); }} style={styles.addrChip}>
                  <Ionicons name="location-outline" size={13} color={colors.brand} />
                  <Text style={styles.addrText} numberOfLines={1}>{a}</Text>
                </Pressable>
              ))}
            </View>
          )}
          {/* Addresses matched from the council register — tap to use the full,
              correct address (or keep typing your own above). */}
          {addrSuggestions.length > 0 && (
            <View style={styles.addrWrap} accessibilityRole="radiogroup" accessibilityLabel="Did you mean one of these addresses?">
              <Text style={styles.addrHint}>Did you mean:</Text>
              {addrSuggestions.map((a) => {
                const on = locText.trim().toLowerCase() === a.toLowerCase();
                return (
                  <Pressable accessibilityRole="radio" accessibilityLabel={a} accessibilityState={{ checked: on }} aria-checked={on} key={a} onPress={() => setLocText(a)} style={[styles.addrChip, on && styles.addrChipOn]}>
                    <Ionicons name="location-outline" size={13} color={on ? colors.onBrand : colors.brand} />
                    <Text style={[styles.addrText, on && styles.onBrand]} numberOfLines={1}>{a}</Text>
                  </Pressable>
                );
              })}
            </View>
          )}
        </>
      )}

      {/* A read-only reminder of what they're reporting (captured on step 1). */}
      {!!description.trim() && (
        <View style={styles.top4}>
          <Text style={styles.moreHead}>Your description</Text>
          <Text style={styles.descRecap}>{description.trim()}</Text>
        </View>
      )}

      {fields.length > 0 && (
        <>
          <View style={styles.spacer3} />
          <Text style={styles.moreHead}>Additional information</Text>
          {/* A `date` and a `checkbox` question used to fall through to a plain
              text box, so a resident typed whatever they liked into a field the
              council had configured as a date, and staff received it. They now
              render as a date picker and a checkbox — the same renderer the
              councillor form uses, so a council configuring an intake field gets
              the same behaviour wherever it is answered. */}
          {fields.map((f) => (
            <View key={f.fieldKey} style={[styles.top3, missingKeys.includes(f.fieldKey) && !String(intake[f.fieldKey] || '').trim() && styles.missingField]}>
              {f.fieldType !== 'checkbox' && <FieldLabel required={f.isRequired}>{f.label}</FieldLabel>}
              {f.fieldType === 'select' ? (
                <Select title={f.label} value={intake[f.fieldKey] || null} options={f.options.map((o) => ({ value: o, label: o }))} onChange={(v) => setIntakeVal(f.fieldKey, v)} placeholder="Choose…" />
              ) : f.fieldType === 'date' ? (
                <DateField label={f.label} value={intake[f.fieldKey] || null} onChange={(v) => setIntakeVal(f.fieldKey, v)} placeholder="Choose a date" allowPast />
              ) : f.fieldType === 'checkbox' ? (
                <CheckRow label={f.label} value={intake[f.fieldKey] === 'Yes'} onChange={(v) => setIntakeVal(f.fieldKey, v ? 'Yes' : '')} />
              ) : (
                <TextInput
                  accessibilityLabel={`${f.label}${f.isRequired ? ', required' : ''}`}
                  value={intake[f.fieldKey] || ''}
                  onChangeText={(v) => setIntakeVal(f.fieldKey, v)}
                  placeholder={f.helpText || ''}
                  placeholderTextColor={colors.textDim}
                  multiline={f.fieldType === 'textarea'}
                  keyboardType={f.fieldType === 'number' ? 'numeric' : f.fieldType === 'phone' ? 'phone-pad' : 'default'}
                  style={f.fieldType === 'textarea' ? styles.textarea : styles.input}
                />
              )}
            </View>
          ))}
        </>
      )}

      {/* Possible-duplicate prompt (in-screen, works on web + native).
          AT THE FOOT OF THE STEP, beside the Submit button that raised it. It
          used to be drawn at the top, so a resident who pressed Submit at the
          bottom of a long form saw nothing happen unless she scrolled back up. */}
      {dup && dup.count > 0 && (
        <View style={styles.dupCard}>
          <Text style={styles.dupTitle}>This may already be reported</Text>
          <Text style={styles.dupSub}>Link your report to an existing request so the council knows it affects more than one person, or report it as a new issue.</Text>
          {dup.matches.slice(0, 3).map((m) => (
            <View key={m.id} style={styles.dupRow}>
              <Text style={styles.dupRef}>Request {m.referenceNumber}{m.mine ? ' · your report' : ''}</Text>
              {/* For someone else's report we show the request type + relative
                  position only — never their exact address or who lodged it. */}
              <Text style={styles.dupMeta}>{[m.type, m.mine ? m.location : m.locationLabel].filter(Boolean).join(' · ')}</Text>
              <Text style={styles.dupMeta}>{[(m.mine ? m.distanceLabel : null), m.status, `${m.reports} report${m.reports === 1 ? '' : 's'}`].filter(Boolean).join(' · ')}</Text>
              {m.mine ? (
                <Button title={`Open your request ${m.referenceNumber}`} variant="ghost"
                  onPress={() => { setDup(null); navigation.navigate('ServiceRequestDetail', { id: m.id, reference: m.referenceNumber }); }}
                  style={styles.top2} />
              ) : (
                <Button title={`Link my report to ${m.referenceNumber}`} onPress={() => addToExisting(m.id)} busy={busy === 'submit'} style={styles.top2} />
              )}
            </View>
          ))}
          <View style={styles.rowGapTop}>
            <Button title="Report a new issue" variant="ghost" onPress={() => { setDup(null); performCreate(false); }} style={styles.fill} />
            <Button title="Cancel" variant="ghost" onPress={() => setDup(null)} style={styles.fill} />
          </View>
        </View>
      )}

      {/* Same gate as Submit, and the one that matters most: this is the button
          a resident reaches for after "Continue editing", and it is the path
          that wrote NULL over a draft's description and location. */}
      <Button title="Save as draft" variant="ghost" onPress={() => submit(true)} busy={busy === 'draft'} disabled={draftPending} style={styles.top5} />
      {/* 26 November testing: a draft can be thrown away from the edit screen too. */}
      {!!draftId && !confirmDelete && <Button title="Delete this draft" variant="danger" onPress={() => setConfirmDelete(true)} style={styles.top2} />}
      {!!draftId && confirmDelete && (
        <View style={styles.top2}>
          <Banner kind="info">Delete this draft? It cannot be brought back.</Banner>
          <Button title={deleting ? 'Deleting…' : 'Yes, delete the draft'} variant="danger" busy={deleting} onPress={deleteThisDraft} style={styles.top2} />
          <Button title="Keep the draft" variant="ghost" onPress={() => setConfirmDelete(false)} style={styles.top2} />
        </View>
      )}
    </Screen>
  );
}

/* REMOVED: `YesNo`, the "Upload Photo: Yes / No" pair.
 *
 * It was a well-built control — a radio group, each option named, the chosen
 * one carried in the accessibility tree rather than in a background colour —
 * for a question that should never have been asked. It stood between a resident
 * looking at a pothole and the camera, and it decided nothing: not attaching a
 * photo is what happens when you attach no photo. The camera and the library
 * are the two buttons now (components/PhotoChooser.tsx).
 *
 * The styles it used (`yesno`, `yn`, `ynOn`, `ynText`, `ynTextOn`) went with
 * it. If a genuine two-way question ever appears on this form, the pattern is
 * still in NewWasteBookingScreen. */

/** One line of the "please check what we understood" card: a label and the
 *  value the AI decided, read out together so a screen reader announces the two
 *  as one thing rather than as two loose runs of text. */
function ReviewRow({ label, value }: { label: string; value: string }) {
  const styles = useStyles();
  return (
    <View style={styles.reviewRow} accessible accessibilityLabel={`${label}: ${value}`}>
      <Text style={styles.reviewRowLabel}>{label}</Text>
      <Text style={styles.reviewRowValue}>{value}</Text>
    </View>
  );
}

function StepDots({ step }: { step: 1 | 2 }) {
  const styles = useStyles();
  return (
    <View style={styles.dots}>
      {/* "Describe it" rather than "Type": the first step now opens with the
          description box, and a resident who has not chosen a type yet should
          not be told that choosing one is where they are. */}
      <Text style={[styles.dotLabel, step === 1 && styles.dotOn]}>1. Describe it</Text>
      <View style={styles.dotLine} />
      <Text style={[styles.dotLabel, step === 2 && styles.dotOn]}>2. Check & submit</Text>
    </View>
  );
}

const useStyles = makeStyles(() => ({
  // The opening card. Carried over from the AI screen this one absorbed, so a
  // resident who used to arrive through the "AI Request" pill recognises where
  // they have landed.
  hero: { flexDirection: 'row', gap: 12, alignItems: 'flex-start', backgroundColor: colors.brandDim, borderRadius: radius.md, padding: spacing(3), marginBottom: spacing(4) },
  heroBadge: { width: 36, height: 36, borderRadius: radius.lg, backgroundColor: colors.white, alignItems: 'center', justifyContent: 'center' },
  heroText: { flex: 1, color: colors.text, fontSize: fs(13.5), lineHeight: 20 },
  // The review card: what the AI decided, before anything is created. Bordered
  // in the brand colour rather than tinted like a banner, because it is not a
  // status message that scrolls past, it is the thing the resident is here to
  // read.
  reviewCard: { borderWidth: 1.5, borderColor: colors.brand, backgroundColor: colors.white, borderRadius: radius.md, padding: spacing(3), marginTop: spacing(3) },
  reviewTitle: { fontWeight: '800', color: colors.brand, fontSize: fs(14), marginBottom: spacing(2) },
  reviewRow: { marginBottom: spacing(2) },
  reviewRowLabel: { color: colors.textDim, fontSize: fs(11), fontWeight: '700', letterSpacing: 0.5, textTransform: 'uppercase' },
  reviewRowValue: { color: colors.text, fontSize: fs(15), fontWeight: '600', marginTop: 1, lineHeight: 21 },
  reviewBody: { color: colors.textDim, fontSize: fs(12.5), lineHeight: 18, marginTop: spacing(1) },
  reviewStamp: { color: colors.textDim, fontSize: fs(11), marginTop: spacing(2) },
  // A request type this council does not take online, and what to do instead.
  referCard: { borderWidth: 1, borderColor: colors.referBorder, backgroundColor: colors.referBg, borderRadius: radius.md, padding: spacing(3), marginTop: spacing(3) },
  referTitle: { fontWeight: '800', color: colors.referFgStrong, fontSize: fs(14), marginBottom: 4 },
  referBody: { color: colors.referFg, fontSize: fs(12.5), lineHeight: 18 },
  // What is about to be lodged, at the top of the step that lodges it.
  summaryCard: { flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white, borderRadius: radius.md, padding: spacing(3), marginBottom: spacing(4) },
  summaryLabel: { color: colors.textDim, fontSize: fs(10.5), fontWeight: '700', letterSpacing: 0.6 },
  summaryType: { color: colors.text, fontSize: fs(15), fontWeight: '700', marginTop: 2, lineHeight: 21 },
  summaryMeta: { color: colors.textDim, fontSize: fs(12.5), marginTop: 2 },
  dots: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: spacing(3) },
  dotLabel: { color: colors.textDim, fontSize: fs(12), fontWeight: '700' },
  dotOn: { color: colors.brand },
  dotLine: { flex: 1, height: 1, backgroundColor: colors.line },
  input: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white, borderRadius: radius.sm, paddingHorizontal: 14, paddingVertical: 13, fontSize: fs(16), color: colors.text },
  textarea: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white, borderRadius: radius.sm, paddingHorizontal: 14, paddingVertical: 12, fontSize: fs(16), color: colors.text, minHeight: 92, textAlignVertical: 'top' },
  preview: { width: '100%', height: 190, borderRadius: radius.sm, backgroundColor: colors.brandDim },
  /* Small enough that five of them fit on a phone without scrolling the form
     away, big enough to tell two photographs of the same kerb apart. */
  previewSmall: { width: 84, height: 84, borderRadius: radius.sm, backgroundColor: colors.brandDim },
  photoIndex: { fontWeight: '700', fontSize: fs(14), color: colors.text, marginBottom: 2 },
  placeCard: { marginTop: spacing(2), padding: spacing(3), borderRadius: radius.sm, backgroundColor: colors.brandDim, gap: 4 },
  placeHead: { fontWeight: '700', fontSize: fs(14), color: colors.text },
  dim: { color: colors.textDim, fontSize: fs(13) },
  propWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: spacing(3) },
  propChip: { flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderColor: colors.brand, borderRadius: radius.pill, paddingHorizontal: 12, paddingVertical: 8, backgroundColor: colors.white, maxWidth: '100%' },
  propChipOn: { backgroundColor: colors.brand },
  propText: { color: colors.brand, fontWeight: '600', fontSize: fs(12), flexShrink: 1 },
  addrWrap: { marginTop: spacing(2), gap: 6 },
  addrHint: { color: colors.textDim, fontSize: fs(12), fontWeight: '600' },
  addrChip: { flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderColor: colors.brand, borderRadius: radius.pill, paddingHorizontal: 12, paddingVertical: 8, backgroundColor: colors.white, alignSelf: 'flex-start', maxWidth: '100%' },
  addrChipOn: { backgroundColor: colors.brand },
  addrText: { color: colors.brand, fontWeight: '600', fontSize: fs(12.5), flexShrink: 1 },
  descHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  /* 44 HIGH. "Fill with AI" measured 103 by 29 in the shipped bundle, which is
     the smallest target on the screen and the control the whole AI intake exists
     for. It sits inline beside the "Describe the issue" label, so the height
     comes from the pill rather than from the row. */
  aiBtn: { flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: colors.brand, borderRadius: radius.pill, minHeight: 44, paddingHorizontal: 14, paddingVertical: 7 },
  aiBtnText: { color: colors.onBrand, fontWeight: '700', fontSize: fs(12) },
  /* Build 27: Report from a photo, a full-width outlined button under the box's label. */
  photoBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, borderWidth: 1.5, borderColor: colors.brand, borderRadius: radius.pill, minHeight: 44, paddingHorizontal: 14, paddingVertical: 8, marginTop: 8, marginBottom: 8 },
  photoBtnText: { color: colors.brand, fontWeight: '700', fontSize: fs(14) },
  /* Build 28: the photo's findings, under the button. */
  photoCard: { borderWidth: 1.5, borderColor: colors.brand, borderRadius: radius.md, padding: 14, marginBottom: 10, backgroundColor: colors.card },
  aiHint: { color: colors.textDim, fontSize: fs(12), marginTop: 6 },
  descRecap: { color: colors.text, fontSize: fs(14), marginTop: 6, lineHeight: 20 },
  moreHead: { ...type.label, color: colors.brand, textTransform: 'uppercase', letterSpacing: 0.5 },
  missingField: { borderWidth: 1, borderColor: colors.danger, backgroundColor: colors.dangerBg, borderRadius: radius.md, padding: spacing(2) },
  dupCard: { borderWidth: 1, borderColor: colors.referBorder, backgroundColor: colors.referBg, borderRadius: radius.md, padding: spacing(3), marginBottom: spacing(3) },
  dupTitle: { fontWeight: '800', color: colors.referFgStrong, fontSize: fs(14), marginBottom: 4 },
  dupSub: { color: colors.referFg, fontSize: fs(12.5), lineHeight: 18, marginBottom: spacing(2) },
  dupRow: { borderTopWidth: 1, borderTopColor: 'rgba(138,109,0,0.15)', paddingTop: spacing(2), marginTop: spacing(2) },
  dupRef: { fontWeight: '700', color: colors.text, fontSize: fs(14) },
  dupMeta: { color: colors.textDim, fontSize: fs(12.5), marginTop: 2 },
  // The confirmation screen. Copied verbatim from the councillor wizard rather
  // than restyled: the two forms are the same journey, and an ending that looks
  // subtly different is one more thing to learn twice.
  doneWrap: { alignItems: 'center', paddingTop: spacing(6) },
  doneIcon: { width: 68, height: 68, borderRadius: 34, backgroundColor: tint.green.bg, alignItems: 'center', justifyContent: 'center', marginBottom: spacing(4) },
  doneTitle: { fontSize: fs(18), fontWeight: '700', color: colors.text, textAlign: 'center' },
  refBox: { alignItems: 'center', backgroundColor: colors.white, borderRadius: radius.md, borderWidth: 1, borderColor: colors.line, paddingHorizontal: spacing(8), paddingVertical: spacing(4), marginTop: spacing(4) },
  refLabel: { color: colors.textDim, fontSize: fs(10.5), fontWeight: '700', letterSpacing: 0.6 },
  refValue: { color: colors.brand, fontSize: fs(26), fontWeight: '700', marginTop: 4 },
  doneBody: { color: colors.textDim, fontSize: fs(13.5), lineHeight: 20, textAlign: 'center', marginVertical: spacing(5) },
  /* moved from inline styles (Styling R3) */
  bottom3: { marginBottom: spacing(3) },
  spacer2: { height: spacing(2) },
  spacer4: { height: spacing(4) },
  spacer3: { height: spacing(3) },
  rowGap: { flexDirection: 'row', gap: 10 },
  fill: { flex: 1 },
  flex1_4: { flex: 1.4 },
  rowGapBottom: { flexDirection: 'row', gap: 10, marginBottom: spacing(3) },
  pressFaded: { opacity: 0.5 },
  invalid: { borderColor: colors.danger },
  rowCentredGap: { flexDirection: 'row', alignItems: 'center', gap: spacing(3), marginBottom: spacing(3) },
  top3: { marginTop: spacing(3) },
  top2: { marginTop: spacing(2) },
  flex1_6: { flex: 1.6 },
  onBrand: { color: colors.onBrand },
  top4: { marginTop: spacing(4) },
  rowGapTop: { flexDirection: 'row', gap: 10, marginTop: spacing(2) },
  top5: { marginTop: spacing(5) },
}));
