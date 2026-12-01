import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '../components/icons';
import { colors, radius, spacing, tint, makeStyles, fs } from '../theme';
import { Banner, Button, Card, Loading } from '../components/ui';
import { CheckRow, FieldLabel, Select } from '../components/inputs';
import { DateField } from '../components/Calendar';
import { Screen } from '../components/Screen';
import { portal } from '../api/portal';
import { pickDocument } from '../util/image';
import { clearDraft, loadDraft, saveDraft } from '../util/draft';
import type { CouncillorRequestType, IntakeField, UploadImage } from '../api/types';
import type { AppScreenProps } from '../navigation/types';

/**
 * Lodge a councillor request.
 *
 * Built as the SAME WIZARD as the resident service-request form
 * (NewServiceRequestScreen), deliberately and down to the details: the two-step
 * "Type" → "Information Required" split, the step indicator, the Cancel /
 * Continue then Back / Submit footers, the Category-then-Type selects, the
 * "Save as draft" at the foot of the last step, and the same components and
 * spacing throughout.
 *
 * That sameness is the feature. A councillor is usually also a resident using
 * the resident side of the app, and two lodgement forms that behave differently
 * is a thing to learn twice for no reason. It also happens to match the shape of
 * the product councils are migrating from, whose screens are called "Service
 * Request Type" and "Information Required".
 *
 * Where it improves on that product:
 *  - "Please include any resident or property details if applicable" was a
 *    sentence of instruction above a free-text box. Here they are real fields,
 *    so the details arrive structured and staff can contact the resident without
 *    reading the request first.
 *  - Date and checkbox questions render as a date picker and a checkbox. The
 *    original — and, until now, our own resident form — degraded both to a plain
 *    text box, so a councillor typed whatever they liked and staff received it.
 *  - A request can be SAVED AS A DRAFT. The original offered only Continue or
 *    Cancel, so a councillor interrupted halfway lost what they had typed.
 *  - The confirmation is a screen holding the reference number, not a modal that
 *    has to be dismissed before it can be written down.
 */
export function NewCouncillorRequestScreen({ navigation, route }: AppScreenProps<'NewCouncillorRequest'>) {
  const styles = useStyles();
  const draftId = route.params?.draftId;

  const [types, setTypes] = useState<CouncillorRequestType[] | null>(null);
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [typeId, setTypeId] = useState<string | null>(null);
  const [step, setStep] = useState<1 | 2>(1);

  const [fields, setFields] = useState<IntakeField[]>([]);
  const [intake, setIntake] = useState<Record<string, string>>({});
  const [title, setTitle] = useState('');
  // Where the matter is. Most councillor types concern a place — a site, a
  // pothole, a park — and their own guidance asks for the address; until now
  // the form had no field for one, so it could only ever be buried in prose.
  const [location, setLocation] = useState('');
  const [files, setFiles] = useState<UploadImage[]>([]);

  const [busy, setBusy] = useState<null | 'submit' | 'draft'>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ reference?: string; id?: string } | null>(null);

  const setIntakeVal = (k: string, v: any) => setIntake((s) => ({ ...s, [k]: v ?? '' }));
  const chosen = types?.find((t) => t.id === typeId) || null;

  // The catalogue, grouped the way the service-request wizard groups it.
  const categories = useMemo(() => {
    const seen = new Map<string, string>();
    for (const t of types || []) if (t.category) seen.set(t.category, t.category);
    return [...seen.keys()].sort().map((c) => ({ value: c, label: c }));
  }, [types]);
  // A council with one councillor category should not be made to pick it. The
  // select appears only when there is a real choice to make.
  const showCategory = categories.length > 1;
  const typeOptions = useMemo(
    () => (types || [])
      .filter((t) => !showCategory || !categoryId || t.category === categoryId)
      .map((t) => ({ value: t.id, label: t.name })),
    [types, categoryId, showCategory],
  );

  useEffect(() => {
    portal.councillorRequestTypes()
      .then(setTypes)
      .catch((e: any) => { setError(e?.message || 'Could not load the request types.'); setTypes([]); });
  }, []);

  // Re-opening a saved draft: load every answer back, including any for
  // questions this form is not showing yet, so a re-save cannot silently drop
  // them. (Same draft-preservation rule as the resident form.)
  const [prefilled, setPrefilled] = useState(false);
  /**
   * The draft was asked for and has not arrived. NOTHING may be saved while this
   * is true.
   *
   * Reporting the failure, which this screen has always done, is only half of
   * it. `submit(true)` skips every validation guard, so an empty form still
   * saves, and the server's UPDATE writes `description` and `location_text`
   * straight through without a COALESCE, so a save over an unloaded draft
   * blanks the two fields the councillor opened it to keep. Editing a draft must
   * never drop saved fields, resident or staff.
   */
  const draftPending = !!draftId && !prefilled;
  const [draftError, setDraftError] = useState<string | null>(null);
  /* Bumped by the "Try again" button, to send the effect below round once more.
   *
   * Without it a failed draft load was PERMANENT. The effect's dependencies were
   * `draftId` and `prefilled`, and a failure changes neither, so it never ran
   * again: Submit and Save as draft stayed disabled for the rest of the screen's
   * life and the councillor's only way forward was to back out of a draft they
   * could no longer open. That is the same trap the resident wizard had, and
   * this is the same counter it fixed it with (`draftAttempt` there). */
  const [draftAttempt, setDraftAttempt] = useState(0);
  useEffect(() => {
    if (!draftId || prefilled) return;
    setDraftError(null);
    portal.councillorRequest(draftId).then((d) => {
      setTypeId(d.typeId || null);
      setTitle(d.description || '');
      setLocation(d.location || '');
      const raw = d.intakeData || {};
      setIntake(Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, v == null ? '' : String(v)])));
      setStep(2);
      setPrefilled(true);
    }).catch((e: { message?: string }) => {
      // The server's own reason, ended with a full stop so it runs on into the
      // sentence saying what to do about it.
      const why = (e?.message || '').trim() || 'Could not open that draft.';
      setDraftError(`${why.endsWith('.') ? why : `${why}.`} Nothing has been saved over it, and nothing can be until it loads. Tap “Try again”, or go back and open the draft again from your draft requests.`);
    });
  }, [draftId, prefilled, draftAttempt]);

  /* ==================================================================
   * THE HALF-FINISHED REQUEST, KEPT ON THE DEVICE
   * ==================================================================
   *
   * The same change, for the same reason, as the resident service-request
   * wizard — and the two forms are deliberately the same journey, so they keep
   * an interrupted one the same way. Everything typed here lived in React state
   * and nowhere else, and "Save as draft" is a NETWORK CALL: a councillor on a
   * train, or in a council chamber with no signal, had no way at all to keep
   * what they had written.
   *
   * It goes to util/draft.ts, which is scoped to the signed-in account and
   * cleared at sign-out. Read the long note in NewServiceRequestScreen for why
   * the ATTACHMENTS are not kept: the store is SecureStore on a phone, where a
   * value of a couple of kilobytes is the practical limit, and a base64
   * document is far past it — so keeping one would fail on the largest and most
   * important requests and take the text down with it.
   */
  const localDraftName = draftId ? `councillor_request_${draftId}` : 'councillor_request_new';
  /** What was brought back, shown in a live region with the way to undo it. */
  const [restoredNote, setRestoredNote] = useState<string | null>(null);
  /** The device has been asked. NOTHING is written back before it has been. */
  const [restoreDone, setRestoreDone] = useState(false);

  useEffect(() => {
    if (restoreDone) return;
    // A server draft is the source of truth for what was saved; the device copy
    // is only what has been typed since it was opened.
    if (draftId && !prefilled) return;
    let alive = true;
    loadDraft<any>(localDraftName).then((d) => {
      if (!alive) return;
      if (d && typeof d === 'object') {
        if (d.categoryId) setCategoryId(d.categoryId);
        if (d.typeId) setTypeId(d.typeId);
        if (d.title) setTitle(d.title);
        if (d.location) setLocation(d.location);
        if (d.intake && typeof d.intake === 'object') setIntake((s) => ({ ...s, ...d.intake }));
        const anything = d.title || d.typeId || d.location || (d.intake && Object.keys(d.intake).length);
        if (anything) {
          setRestoredNote(
            'We kept what you had written on this device, so you can carry on where you left off.'
            + (d.hadFiles ? ' Any files you had attached will need attaching again.' : '')
            + ' Nothing has been sent to the council.',
          );
        }
      }
      setRestoreDone(true);
    }).catch(() => { if (alive) setRestoreDone(true); });
    return () => { alive = false; };
  }, [localDraftName, draftId, prefilled, restoreDone]);

  // Written on every change. Two guards, both to avoid writing a blank over
  // something real: never before the device has been read, and never while a
  // server draft is still arriving.
  useEffect(() => {
    if (!restoreDone) return;
    if (draftId && !prefilled) return;
    const anything = title.trim() || typeId || location.trim()
      || Object.values(intake).some((v) => String(v ?? '').trim());
    if (!anything) return;
    saveDraft(localDraftName, { categoryId, typeId, title, location, intake, hadFiles: files.length > 0 });
  }, [restoreDone, draftId, prefilled, localDraftName, categoryId, typeId, title, location, intake, files.length]);

  /** Throw the device copy away — lodged, saved to the server, or started again. */
  const forgetLocalDraft = useCallback(() => {
    setRestoredNote(null);
    clearDraft(localDraftName);
  }, [localDraftName]);

  /** Empty the form and forget what was kept on the device. */
  const startAgain = useCallback(() => {
    setStep(1); setTypeId(null); setCategoryId(null);
    setTitle(''); setLocation(''); setIntake({}); setFiles([]); setError(null);
    forgetLocalDraft();
  }, [forgetLocalDraft]);

  // The failed-draft notice and the way to act on it, shown on whichever step
  // the councillor is looking at: a draft opens on step 2, but a failed one
  // never gets there, so the explanation has to travel with both footers.
  const draftBanner = draftError ? (
    <>
      <Banner kind="error">{draftError}</Banner>
      <Button title="Try again" variant="ghost" onPress={() => setDraftAttempt((k) => k + 1)} style={styles.bottom3} />
    </>
  ) : null;

  useEffect(() => {
    if (!typeId) { setFields([]); return; }
    let alive = true;
    // Swallowing this drew step 2 with "This request type has no further
    // questions" over a type that has several, so a councillor submitted without
    // being asked them and the server refused for a box that was never on the
    // screen. Say it instead.
    portal.councillorRequestTypeFields(typeId).then((f) => { if (alive) setFields(f); })
      .catch((e: { message?: string }) => {
        if (alive) setError(e?.message || 'Could not load the questions for this request type. Close this form and open it again to try once more.');
      });
    return () => { alive = false; };
  }, [typeId]);

  const addFile = async () => {
    try {
      const f = await pickDocument();
      if (f) setFiles((s) => [...s, { dataBase64: f.dataBase64, contentType: f.contentType, filename: f.filename }]);
    } catch (e: any) {
      setError(e?.message || 'That file could not be attached.');
    }
  };

  const goStep2 = () => {
    if (!typeId) { setError('Choose a request type.'); return; }
    setError(null);
    setStep(2);
  };

  const submit = async (asDraft: boolean) => {
    // Belt and braces behind the disabled footer buttons. See `draftPending`:
    // saving before the draft has arrived writes blanks over it.
    if (draftPending) {
      setError(draftError
        ? 'This draft has not loaded, so saving now would wipe what you have already saved. Tap “Try again” above to load it first.'
        : 'This draft is still loading. Please wait a moment, then try again.');
      return;
    }
    if (!typeId) { setError('Choose a request type.'); return; }
    if (!asDraft) {
      const missing = fields.filter((f) => f.isRequired && !String(intake[f.fieldKey] || '').trim()).map((f) => f.label);
      if (missing.length) { setError(`Please complete: ${missing.join(', ')}`); return; }
      // A type whose location_mode is 'required' is refused server-side without
      // one, so ask for it here rather than letting the submit fail.
      if (chosen?.locationMode === 'required' && !location.trim()) { setError('Enter the location this request is about.'); return; }
    }
    setBusy(asDraft ? 'draft' : 'submit'); setError(null);
    try {
      const intakeData = Object.fromEntries(Object.entries(intake).filter(([, v]) => String(v).trim() !== ''));
      const res = await portal.createCouncillorRequest({
        id: draftId,
        typeId,
        description: title.trim() || undefined,
        location: location.trim() || undefined,
        intakeData: Object.keys(intakeData).length ? intakeData : undefined,
        isDraft: asDraft,
        attachments: files.length ? files : undefined,
      });
      /* The device copy goes on both endings: a lodged request must never be
         waiting as a restored draft, and one saved to the SERVER is now held by
         the council — a second copy here would restore an older version over
         the one just saved. */
      forgetLocalDraft();
      if (asDraft) navigation.goBack();
      else setDone({ reference: res.referenceNumber, id: res.id });
    } catch (e: any) {
      setError(e?.message || 'Your request could not be submitted.');
    } finally {
      setBusy(null);
    }
  };

  // ---------- Confirmation ----------
  if (done) {
    return (
      <Screen title="Request submitted">
        <View style={styles.doneWrap}>
          <View style={styles.doneIcon}><Ionicons name="checkmark" size={34} color={tint.green.fg} /></View>
          <Text style={styles.doneTitle}>Your request has been submitted</Text>
          {!!done.reference && (
            <View style={styles.refBox}>
              <Text style={styles.refLabel}>REFERENCE</Text>
              <Text style={styles.refValue}>{done.reference}</Text>
            </View>
          )}
          <Text style={styles.doneBody}>
            A confirmation has been sent to your email address. You can follow progress, and add anything
            further, from Councillor Requests.
          </Text>
          <Button title="Done" onPress={() => navigation.goBack()} />
          <View style={styles.spacer2} />
          <Button
            title="Submit another"
            variant="ghost"
            // The same reset "Start again" uses, so there is one definition of
            // what an empty form is — and it clears the device copy as well,
            // which matters most here: the request just lodged must not come
            // back as a restored draft.
            onPress={() => { setDone(null); startAgain(); }}
          />
        </View>
      </Screen>
    );
  }

  if (types === null) {
    return (
      <Screen title="Councillor Request Type">
        <Loading label="Loading…" />
      </Screen>
    );
  }

  // ---------- Step 1: type + description + attachments ----------
  if (step === 1) {
    return (
      <Screen footerNote={<Banner kind="error">{error}</Banner>}
        title="Councillor Request Type"
        footer={
          <View style={styles.rowGap}>
            <Button title="Cancel" variant="ghost" onPress={() => navigation.goBack()} style={styles.fill} />
            <Button title="Continue" onPress={goStep2} style={styles.flex1_4} />
          </View>
        }
      >
        {draftBanner}
        {/* What was brought back from the device, and the way to refuse it. The
            sentence is in the shared Banner — already mounted, and already a
            live region, so it is spoken rather than appearing silently (WCAG
            4.1.3) — with the two controls beneath it. */}
        <Banner kind="info">{restoredNote}</Banner>
        {!!restoredNote && (
          <View style={styles.rowGapBottom}>
            <Button title="Start again" variant="ghost" onPress={startAgain} style={styles.fill} />
            <Button title="Keep it" variant="ghost" onPress={() => setRestoredNote(null)} style={styles.fill} />
          </View>
        )}
        <StepDots step={1} />

        {showCategory && (
          <>
            <FieldLabel required>Request Category</FieldLabel>
            <Select
              title="Request Category"
              value={categoryId}
              options={categories}
              onChange={(v) => { setCategoryId(v); setTypeId(null); }}
              placeholder="Choose a category"
            />
            <View style={styles.spacer3} />
          </>
        )}

        <FieldLabel required>Request Type</FieldLabel>
        <Select
          title="Request Type"
          value={typeId}
          options={typeOptions}
          onChange={setTypeId}
          placeholder={showCategory && !categoryId ? 'Choose a category first' : 'Choose a type'}
        />
        {!!chosen?.description && <Text style={styles.typeHint}>{chosen.description}</Text>}

        <View style={styles.spacer4} />
        <FieldLabel>Description / title</FieldLabel>
        {/* The FieldLabel above renders a <Text>, which is a <div> on the web
            build, and nothing ties the two together, so this box announced as
            "edit, blank" (WCAG 4.1.2, 3.3.2). Named word for word with the
            caption a sighted resident reads. */}
        <TextInput
          accessibilityLabel="Description / title"
          value={title}
          onChangeText={setTitle}
          placeholder="A short summary, e.g. “Copy of the HR policy”"
          placeholderTextColor={colors.textDim}
          multiline
          style={styles.textarea}
        />

        {/* The place the matter concerns, when this type is about one. Which
            types are is council configuration (`location_mode`) that arrives
            with the catalogue, so a council can add or retire a type without an
            app release and the form still asks the right questions. */}
        {chosen?.locationMode !== 'none' && (
          <>
            <View style={styles.spacer4} />
            <FieldLabel required={chosen?.locationMode === 'required'}>Location</FieldLabel>
            <TextInput
              accessibilityLabel="Location"
              value={location}
              onChangeText={setLocation}
              placeholder="The address, street, park or site this is about"
              placeholderTextColor={colors.textDim}
              style={styles.input}
            />
            <Text style={styles.hint}>Staff use this to find the site — it is what the queue is filtered and reported on.</Text>
          </>
        )}

        <View style={styles.spacer4} />
        <FieldLabel>Attachments</FieldLabel>
        <Text style={styles.hint}>Images, PDFs or plain text — receipts, letters, photographs.</Text>
        {files.map((f, i) => (
          <View key={`${f.filename}-${i}`} style={styles.fileRow}>
            <Ionicons name="document-attach-outline" size={16} color={colors.textDim} />
            <Text style={styles.fileName} numberOfLines={1}>{f.filename || 'Attachment'}</Text>
            {/* SIZED, NOT hitSlop. This carried `hitSlop={8}` and no width or
                height, which on the build residents actually run is an 18px
                target: react-native-web's Pressable ignores hitSlop entirely, so
                the tap area is the size of the glyph. It is the control that
                discards an attachment somebody has just chosen, on a phone, and
                it was the hardest thing on this screen to hit.

                It went unseen because the gate's scan for exactly this looked for
                `<Pressable[^>]*hitSlop=`, and `[^>]*` stops at the first `>` —
                which is the one in the `() =>` on the line above, so the tag was
                never matched at all. 44×44 is the minimum target everywhere else
                in this app (AppHeader's iconBtn, the calendar's month arrows). */}
            <Pressable accessibilityRole="button" accessibilityLabel={`Remove attachment ${f.filename || 'Attachment'}`}
              onPress={() => setFiles((s) => s.filter((_, j) => j !== i))}
              style={styles.pressTallCentredMiddle}>
              <Ionicons name="close-circle" size={18} color={colors.textDim} />
            </Pressable>
          </View>
        ))}
        <Card style={styles.top3}>
          <Pressable accessibilityRole="button" style={styles.picker} onPress={addFile}>
            <Ionicons name="attach-outline" size={26} color={colors.brand} />
            <Text style={styles.pickerText}>Add an attachment…</Text>
          </Pressable>
        </Card>
      </Screen>
    );
  }

  // ---------- Step 2: the type's questions ----------
  return (
    <Screen footerNote={<Banner kind="error">{error}</Banner>}
      title="Information Required"
      footer={
        <View style={styles.rowGap}>
          <Button title="Back" variant="ghost" onPress={() => { setError(null); setStep(1); }} style={styles.fill} />
          {/* Disabled until the draft being edited has actually loaded (see
              `draftPending`). */}
          <Button title="Submit" onPress={() => submit(false)} busy={busy === 'submit'} disabled={draftPending} style={styles.flex1_4} />
        </View>
      }
    >
      {draftBanner}
      <StepDots step={2} />

      {!!chosen?.instructions && (
        <View style={styles.guidance}>
          <Text style={styles.guidanceText}>{chosen.instructions}</Text>
        </View>
      )}

      {fields.length === 0 ? (
        <Text style={styles.hint}>This request type has no further questions — submit when you are ready.</Text>
      ) : (
        fields.map((f) => (
          <View key={f.fieldKey} style={styles.top3}>
            {f.fieldType !== 'checkbox' && <FieldLabel required={f.isRequired}>{f.label}</FieldLabel>}
            {f.fieldType === 'select' ? (
              <Select
                title={f.label}
                value={intake[f.fieldKey] || null}
                options={f.options.map((o) => ({ value: o, label: o }))}
                onChange={(v) => setIntakeVal(f.fieldKey, v)}
                placeholder="Choose…"
              />
            ) : f.fieldType === 'date' ? (
              <DateField value={intake[f.fieldKey] || null} onChange={(v) => setIntakeVal(f.fieldKey, v)} placeholder="Choose a date" allowPast />
            ) : f.fieldType === 'checkbox' ? (
              <CheckRow
                label={f.label}
                value={intake[f.fieldKey] === 'Yes'}
                onChange={(v) => setIntakeVal(f.fieldKey, v ? 'Yes' : '')}
              />
            ) : (
              <TextInput
                // The council configures these questions, so the caption is
                // `f.label` and so is the accessible name. The help text is the
                // placeholder and disappears the moment anybody types, which is
                // why it cannot be the name.
                accessibilityLabel={f.label}
                value={intake[f.fieldKey] || ''}
                onChangeText={(v) => setIntakeVal(f.fieldKey, v)}
                placeholder={f.helpText || ''}
                placeholderTextColor={colors.textDim}
                multiline={f.fieldType === 'textarea'}
                keyboardType={f.fieldType === 'number' ? 'numeric' : f.fieldType === 'phone' ? 'phone-pad' : 'default'}
                style={f.fieldType === 'textarea' ? styles.textarea : styles.input}
              />
            )}
            {!!f.helpText && f.fieldType !== 'text' && f.fieldType !== 'textarea' && (
              <Text style={styles.hint}>{f.helpText}</Text>
            )}
          </View>
        ))
      )}

      {/* Same gate as Submit, and the one that matters most: this is the path
          that would write NULL over a saved draft's description and location. */}
      <Button title="Save as draft" variant="ghost" onPress={() => submit(true)} busy={busy === 'draft'} disabled={draftPending} style={styles.top5} />
    </Screen>
  );
}

/** The same step indicator the service-request wizard uses. */
function StepDots({ step }: { step: 1 | 2 }) {
  const styles = useStyles();
  return (
    <View style={styles.dots}>
      <Text style={[styles.dotLabel, step === 1 && styles.dotOn]}>1. Type</Text>
      <View style={styles.dotLine} />
      <Text style={[styles.dotLabel, step === 2 && styles.dotOn]}>2. Information</Text>
    </View>
  );
}

const useStyles = makeStyles(() => ({
  dots: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: spacing(3) },
  dotLabel: { color: colors.textDim, fontSize: fs(12), fontWeight: '700' },
  dotOn: { color: colors.brand },
  dotLine: { flex: 1, height: 1, backgroundColor: colors.line },
  input: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white, borderRadius: radius.sm, paddingHorizontal: 14, paddingVertical: 13, fontSize: fs(16), color: colors.text },
  textarea: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white, borderRadius: radius.sm, paddingHorizontal: 14, paddingVertical: 12, fontSize: fs(16), color: colors.text, minHeight: 92, textAlignVertical: 'top' },
  hint: { color: colors.textDim, fontSize: fs(12.5), marginTop: 6, lineHeight: 18 },
  typeHint: { color: colors.textDim, fontSize: fs(12.5), marginTop: 8, lineHeight: 18 },
  guidance: { backgroundColor: tint.blue.bg, borderRadius: radius.md, padding: spacing(4), marginBottom: spacing(2) },
  guidanceText: { color: tint.blue.fg, fontSize: fs(13), lineHeight: 19 },
  picker: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, paddingVertical: spacing(4) },
  pickerText: { color: colors.brand, fontWeight: '700' },
  fileRow: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: colors.white, borderRadius: radius.sm, borderWidth: 1, borderColor: colors.line, paddingHorizontal: 12, paddingVertical: 10, marginTop: spacing(2) },
  fileName: { flex: 1, color: colors.text, fontSize: fs(13) },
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
  rowGap: { flexDirection: 'row', gap: 10 },
  fill: { flex: 1 },
  flex1_4: { flex: 1.4 },
  rowGapBottom: { flexDirection: 'row', gap: 10, marginBottom: spacing(3) },
  spacer3: { height: spacing(3) },
  spacer4: { height: spacing(4) },
  pressTallCentredMiddle: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  top3: { marginTop: spacing(3) },
  top5: { marginTop: spacing(5) },
}));
