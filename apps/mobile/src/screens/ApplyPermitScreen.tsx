import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '../components/icons';
import { colors, radius, spacing, makeStyles, fs } from '../theme';
import { Banner, Button, EmptyState, Loading } from '../components/ui';
import { ContactCouncilButton } from '../components/ContactLink';
import { CheckRow, FieldLabel, Select } from '../components/inputs';
import { DateField } from '../components/Calendar';
import { Screen } from '../components/Screen';
import { portal } from '../api/portal';
import { PortalProperty } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import type { AppScreenProps } from '../navigation/types';
import { money } from '../util/format';



type PermitType = Awaited<ReturnType<typeof portal.permitTypes>>[number];

/**
 * Apply for a council permit, or correct an application already lodged.
 *
 * ONE SCREEN FOR BOTH, reached with `editId` set for the second. The alternative
 * was a second screen that asks the same questions, and the questions belong to
 * the permit type rather than to this file, so a copy would have been a copy of
 * every renderer, every label and every validation rule, drifting from this one
 * the first time a council added a field type. The service request form is built
 * the same way (`draftId`).
 *
 * In edit mode:
 *  - every answer already given is reloaded, including the custom questions. A
 *    form that comes back half empty is a form that deletes the half it did not
 *    show, which is a rule this product has written down.
 *  - the permit TYPE is shown and cannot be changed. A different type is a
 *    different fee and different questions, so the server refuses it, and
 *    offering a picker that can only be refused is worse than not offering one.
 *  - whether editing is open at all is the SERVER'S answer (`canEdit` and
 *    `editClosedReason` on the permit), never this screen's guess from a status.
 */
export function ApplyPermitScreen({ navigation, route }: AppScreenProps<'ApplyPermit'>) {
  const styles = useStyles();
  const { isModuleOn } = useAuth();
  const editId = route.params?.editId || null;
  const [editing, setEditing] = useState<any>(null);
  const [editClosed, setEditClosed] = useState<string | null>(null);
  const [types, setTypes] = useState<PermitType[] | null>(null);
  const [properties, setProperties] = useState<PortalProperty[]>([]);
  const [typeId, setTypeId] = useState<string | null>(null);
  const [propertyId, setPropertyId] = useState<string | null>(null);
  const [location, setLocation] = useState('');
  const [description, setDescription] = useState('');
  const [custom, setCustom] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    /* The permit itself is loaded in the SAME pass as the catalogue, not after
       it, so the form is never drawn empty and then filled in front of the
       resident. `permitTypes` is the active catalogue and an application may be
       on a type a council has since retired, so the type being edited is taken
       from the permit and merged in rather than looked up in that list. */
    Promise.all([portal.permitTypes(), portal.properties(), editId ? portal.permit(editId) : Promise.resolve(null)])
      .then(([t, p, pm]: any[]) => {
        setProperties(p);
        if (!pm) { setTypes(t); return; }
        setEditing(pm);
        if (pm.canEdit === false) setEditClosed(pm.editClosedReason || 'This application can no longer be changed here.');
        const onType: any = {
          id: pm.permitTypeId, name: pm.typeName, category: pm.category, description: null,
          fee: pm.feeTotal, termMonths: null, requiresProperty: pm.requiresProperty,
          asksLocation: pm.asksLocation, locationLabel: pm.locationLabel, locationHint: pm.locationHint,
          descriptionLabel: pm.descriptionLabel, descriptionHint: pm.descriptionHint,
          detailsHeading: pm.detailsHeading,
          /* The type's questions, with the options a Select needs. The permit
             detail returns the fields it SHOWS the applicant (code, label and
             type), which is the right set; the options come from the live
             catalogue entry where the type is still active. */
          fields: (pm.typeFields || []).map((f: any) => {
            const live = ((t || []).find((x: any) => x.id === pm.permitTypeId)?.fields || []).find((x: any) => x.code === f.code);
            return { code: f.code, label: f.label, fieldType: f.fieldType, options: live?.options || [], required: live?.required === true, helpText: live?.helpText || '' };
          }),
        };
        setTypes([onType, ...(t || []).filter((x: any) => x.id !== pm.permitTypeId)]);
        setTypeId(pm.permitTypeId);
        setPropertyId(pm.propertyId || null);
        // The stored location, not the formatted property address the detail
        // falls back to for display: writing that back into the free-text
        // location column would put the address in two places at once.
        setLocation(pm.propertyId ? '' : String(pm.location || ''));
        setDescription(String(pm.description || ''));
        const held: Record<string, string> = {};
        for (const f of pm.typeFields || []) { const v = pm.customData?.[f.code]; if (v != null) held[f.code] = String(v); }
        setCustom(held);
      })
      .catch((e) => { setError(e?.message || (editId ? 'Could not load your application.' : 'Could not load the permit types.')); setTypes([]); });
  }, [editId]);

  const type = useMemo(() => (types || []).find((t) => t.id === typeId) || null, [types, typeId]);
  const typeOptions = useMemo(() => (types || []).map((t) => ({ value: t.id, label: t.category ? `${t.name} · ${t.category}` : t.name })), [types]);
  const setC = (k: string, v: string | null) => setCustom((s) => ({ ...s, [k]: v ?? '' }));

  /**
   * This permit type has to be attached to one of the applicant's own
   * properties, and they have none linked. There is nothing to choose, and the
   * lodgement endpoint refuses without one — so the application form is not
   * offered at all.
   *
   * It used to be: the whole form was fillable, every question answerable, and
   * "Lodge application" answered with "Choose which of your properties this
   * permit is for" beside a list containing no properties. Direct Debit and
   * Hardship already handle their version of this properly; this follows them.
   */
  const needsPropertyDeadEnd = !!type?.requiresProperty && properties.length === 0;

  const submit = async () => {
    setError(null);
    if (!typeId) return setError('Choose the type of permit.');
    if (type?.requiresProperty && !propertyId) return setError('Choose which of your properties this permit is for.');
    for (const f of type?.fields || []) if (f.required && !String(custom[f.code] || '').trim()) return setError(`"${f.label}" is required.`);
    setBusy(true);
    try {
      const customData: Record<string, any> = {};
      for (const f of type?.fields || []) { const v = custom[f.code]; if (v != null && String(v).trim() !== '') customData[f.code] = v; }
      // Nothing is sent for a question this type does not ask. The server drops
      // it as well (a permit type that asks for no place records none), but a
      // form that posts an answer it never displayed is a form that will
      // eventually surprise somebody.
      const loc = type?.asksLocation ? location.trim() : '';
      if (editId) {
        /* Every field is NAMED on an edit, including the empty ones, because on
           this path an empty box means the resident cleared it. The server
           distinguishes "not mentioned" (keep what is stored) from "sent empty"
           (clear it), and a form that posted only its non-empty fields could
           never clear anything. customData carries every question the form drew,
           for the same reason. */
        const everyAnswer: Record<string, any> = {};
        for (const f of type?.fields || []) everyAnswer[f.code] = String(custom[f.code] ?? '');
        await portal.editPermit(editId, {
          propertyId: propertyId || null,
          location: type?.asksLocation ? loc : undefined,
          description: description.trim(),
          customData: everyAnswer,
        });
        navigation.goBack();
      } else {
        const lodged = await portal.applyForPermit({ permitTypeId: typeId, propertyId: propertyId || undefined, location: loc || undefined, description: description.trim() || undefined, customData });
        /* ---- STRAIGHT ON TO PAYING FOR IT ------------------------------
           Lodging used to drop the resident back on the list they started
           from. If the permit carried a fee they then had to work out for
           themselves that they were not finished: find the application they
           had just made, open it, and press Pay. Every other money path in
           this app lands on the payment: a venue booking goes to its own
           detail to be paid, and rates opens the card form.

           `replace`, not `navigate`, so Back from the payment screen returns
           to the list rather than to a filled-in application form that has
           already been lodged and would lodge a second one.

           A permit with NO fee lands on the permit itself, because there is
           nothing to pay and a payment screen that says "nothing to pay"
           would be a dead end at the end of a form. */
        if (!lodged?.id) { navigation.goBack(); return; }
        /* WHAT IS OWING IS ASKED, NOT GUESSED. The type's catalogue fee is not
           always the fee: it comes from the adopted fee schedule for the current
           financial year, so a type showing $0 can still raise a charge and one
           showing $75 can be free this year. The server already works that out
           for the Pay screen, so it is asked here and the answer decides where
           the resident lands. A failed read lands them on the permit, which is
           never wrong, rather than on a payment screen that might have nothing
           to pay. */
        const owing = await portal.permitFees(lodged.id).catch(() => null);
        if (owing && Number(owing.outstanding) > 0 && owing.canPay) {
          navigation.replace('PayPermit', { id: lodged.id, reference: lodged.permitNumber });
        } else {
          navigation.replace('PermitDetail', { id: lodged.id, reference: lodged.permitNumber });
        }
      }
    } catch (e: any) {
      setError(e?.message || (editId ? 'Could not save your changes.' : 'Could not lodge your permit application.'));
      setBusy(false);
    }
  };

  const screenTitle = editId ? `Edit ${editing?.permitNumber ? `permit ${editing.permitNumber}` : 'my application'}` : 'Apply for a permit';
  if (types === null) return <Screen title={screenTitle} scroll={false}><Loading label="Loading…" /></Screen>;

  /* Editing has closed. Shown as the whole screen rather than as a banner over a
     live form: a form somebody can fill in and cannot save is a worse answer
     than no form, and the reason is the server's own sentence, which says what
     to do next instead of only refusing. */
  if (editId && editClosed) {
    return (
      <Screen title={screenTitle} footer={<Button title="Back to my permit" onPress={() => navigation.goBack()} />}>
        <Banner kind="info">{editClosed}</Banner>
        <View style={styles.spacer3} />
        <ContactCouncilButton />
      </Screen>
    );
  }

  return (
    <Screen footerNote={<Banner kind="error">{error}</Banner>} title={screenTitle}
      footer={
        <View style={styles.rowGap}>
          <Button title="Cancel" variant="ghost" onPress={() => navigation.goBack()} style={styles.fill} />
          {/* No Lodge button on a permit type that cannot be lodged. Offering one
              that can only ever refuse is worse than not offering it. */}
          {!needsPropertyDeadEnd && (
            <Button title={busy ? (editId ? 'Saving…' : 'Lodging…') : (editId ? 'Save changes' : 'Lodge application')} busy={busy} onPress={submit} style={styles.flex1_4} />
          )}
        </View>
      }>

      {editId && (
        <Banner kind="info">
          You can correct this application while the council is still looking at it and the fee has not been paid.
          Your changes are recorded on it, so the officer assessing it can see what you changed.
        </Banner>
      )}

      {/* The type stays selectable even in the dead-end case below, so somebody
          who picked the wrong permit can simply pick another one — EXCEPT on an
          edit, where it is read back and not offered: a different type is a
          different fee and a different set of questions, and the server refuses
          it rather than silently re-pricing an application an officer is
          holding. The sentence says what to do instead. */}
      <FieldLabel required>Permit type</FieldLabel>
      {editId ? (
        <>
          <Text style={styles.lockedType}>{type ? (type.category ? `${type.name} · ${type.category}` : type.name) : ''}</Text>
          <Text style={styles.hint}>The type of permit cannot be changed on an application you have lodged. Contact the council, or cancel this one and apply again.</Text>
        </>
      ) : (
        <Select title="Permit type" value={typeId} options={typeOptions} onChange={(v) => { setTypeId(v); setCustom({}); }} placeholder="Choose a permit type" />
      )}

      {needsPropertyDeadEnd && (
        <>
          <EmptyState
            icon={<Ionicons name="home-outline" size={44} color={colors.brandLight} />}
            title="No properties linked yet"
            body={`A ${type!.name} has to be attached to a property on your account, and we can’t see one linked to you. Add your property and the council will confirm it — then you can apply here. If it’s urgent, please contact the council and they’ll take the details.`}
          />
          {/* Module-gated for the same reason the Direct Debit and Hardship
              versions are: a council with My Properties switched off has closed
              that door, and this would walk the resident into it. */}
          {isModuleOn('properties') && (
            <Button title="Add a property" onPress={() => navigation.navigate('AddProperty')} style={styles.top3} />
          )}
          {/* The empty state ends "if it's urgent, please contact the council
              and they'll take the details" — which needs somewhere to go. */}
          <ContactCouncilButton />
        </>
      )}

      {type && !needsPropertyDeadEnd && (
        <>
          {!!type.description && <Text style={styles.desc}>{type.description}</Text>}
          <View style={styles.feeRow}>
            <Ionicons name="pricetag-outline" size={15} color={colors.brand} />
            <Text style={styles.fee}>{Number(type.fee) > 0 ? `Application fee ${money(type.fee)}` : 'No application fee'}</Text>
            {!!type.termMonths && <Text style={styles.term}>· valid {type.termMonths} months</Text>}
          </View>

          <View style={styles.spacer4} />
          <FieldLabel required={type.requiresProperty}>Property{type.requiresProperty ? '' : ' (optional)'}</FieldLabel>
          {properties.length === 0 ? (
            // "or enter a location below" was told to a resident on a permit
            // type that no longer draws a location box, which sends them
            // looking for something that is not there.
            <Text style={styles.dim}>You have no linked properties. Add one from My Properties{type.asksLocation ? ', or enter a location below' : ''}.</Text>
          ) : (
            // A chip can be turned off again as well as on, so these are tick
            // boxes, not radios. Which were ticked was the fill colour alone
            // (WCAG 1.4.1), and nothing reached the accessibility tree either,
            // because React Native Web 0.19 maps no part of accessibilityState
            // (WCAG 4.1.2).
            <View style={styles.propWrap}>
              {properties.map((p) => {
                const on = propertyId === p.propertyId;
                return (
                  <Pressable accessibilityRole="checkbox" accessibilityLabel={p.address} accessibilityState={{ checked: on }} aria-checked={on} key={p.propertyId} onPress={() => setPropertyId(on ? null : p.propertyId)} style={[styles.propChip, on && styles.propChipOn]}>
                    <Ionicons name="home-outline" size={14} color={on ? colors.onBrand : colors.brand} />
                    <Text style={[styles.propText, on && styles.onBrand]} numberOfLines={1}>{p.address}</Text>
                  </Pressable>
                );
              })}
            </View>
          )}

          {/* THESE TWO QUESTIONS BELONG TO THE PERMIT TYPE, NOT TO THIS SCREEN.
              They used to be three string literals written here: "Location /
              description of works", "Where the permit applies (if not a property
              above)" and "Briefly describe what you're applying for", asked of
              every permit a council issues. A resident registering a dog was
              asked to describe the works, which is not a wording nicety: it is
              the product telling somebody it has no idea what they are doing, on
              the screen where it is about to charge them a fee.

              The council sets the wording on the type, beside the fee and the
              term, and the API resolves it from the type's category where they
              have not. There is deliberately NO fallback here: a default in this
              file is exactly how "description of works" would come back.

              A type that has no second place to ask about does not ask. A
              companion animal registration is about an animal kept at the
              applicant's own address, and a mobility parking permit is about a
              person rather than a place; both were being asked where the permit
              applies, and neither had an answer to give. */}
          {type.asksLocation && (
            <>
              <View style={styles.spacer3} />
              <FieldLabel>{type.locationLabel}</FieldLabel>
              {/* A FieldLabel renders a <Text>, so React Native Web cannot tie
                  it to the box underneath and this announced as "edit, blank"
                  (WCAG 4.1.2 / 3.3.2). The accessible name is the caption the
                  sighted user is already reading, not the placeholder, which
                  disappears as soon as anything is typed. */}
              <TextInput accessibilityLabel={type.locationLabel} value={location} onChangeText={setLocation} placeholder={type.locationHint} placeholderTextColor={colors.textDim} style={styles.input} />
            </>
          )}

          <View style={styles.spacer3} />
          {/* The description box had no caption of its own at all, only a
              placeholder, so the one question every permit type asks was the one
              a resident could no longer read once they had started answering
              it. It has a label now, and the label is the type's own. */}
          <FieldLabel>{type.descriptionLabel}</FieldLabel>
          <TextInput accessibilityLabel={type.descriptionLabel} value={description} onChangeText={setDescription} placeholder={type.descriptionHint} placeholderTextColor={colors.textDim} multiline style={styles.textarea} />

          {(type.fields || []).length > 0 && (
            <>
              <View style={styles.spacer4} />
              <Text style={styles.moreHead}>{type.detailsHeading}</Text>
              {/* A `date` and a `checkbox` question used to fall through to a
                  plain text box, so a resident typed "next Friday" into a field
                  the council had configured as an event date and an assessing
                  officer received it. They render as a date picker and a
                  checkbox — the same renderers the service-request and
                  councillor forms use, so a field type behaves the same way
                  wherever a council puts it. */}
              {type.fields.map((f) => (
                <View key={f.code} style={styles.top3}>
                  {f.fieldType !== 'checkbox' && <FieldLabel required={f.required}>{f.label}</FieldLabel>}
                  {f.fieldType === 'select' ? (
                    <Select title={f.label} value={custom[f.code] || null} options={f.options.map((o) => ({ value: o, label: o }))} onChange={(v) => setC(f.code, v)} placeholder="Choose…" />
                  ) : f.fieldType === 'date' ? (
                    <DateField label={f.label} value={custom[f.code] || null} onChange={(v) => setC(f.code, v)} placeholder="Choose a date" allowPast />
                  ) : f.fieldType === 'checkbox' ? (
                    <CheckRow label={f.label} value={custom[f.code] === 'Yes'} onChange={(v) => setC(f.code, v ? 'Yes' : '')} />
                  ) : (
                    <TextInput accessibilityLabel={`${f.label}${f.required ? ', required' : ''}`} value={custom[f.code] || ''} onChangeText={(v) => setC(f.code, v)} placeholder={f.helpText || ''} placeholderTextColor={colors.textDim}
                      multiline={f.fieldType === 'textarea'} keyboardType={f.fieldType === 'number' ? 'numeric' : 'default'}
                      style={f.fieldType === 'textarea' ? styles.textarea : styles.input} />
                  )}
                  {!!f.helpText && f.fieldType !== 'text' && f.fieldType !== 'textarea' && <Text style={styles.hint}>{f.helpText}</Text>}
                </View>
              ))}
            </>
          )}
        </>
      )}
    </Screen>
  );
}

const useStyles = makeStyles(() => ({
  desc: { color: colors.textDim, fontSize: fs(13), marginTop: spacing(2), lineHeight: 19 },
  feeRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: spacing(2) },
  fee: { color: colors.brand, fontWeight: '700', fontSize: fs(13.5) },
  term: { color: colors.textDim, fontSize: fs(12.5) },
  dim: { color: colors.textDim, fontSize: fs(13), marginTop: spacing(2) },
  propWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: spacing(2) },
  propChip: { flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderColor: colors.brand, borderRadius: radius.pill, paddingHorizontal: 12, paddingVertical: 8, backgroundColor: colors.white, maxWidth: '100%' },
  propChipOn: { backgroundColor: colors.brand },
  propText: { color: colors.brand, fontWeight: '600', fontSize: fs(12), flexShrink: 1 },
  input: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white, borderRadius: radius.sm, paddingHorizontal: 14, paddingVertical: 13, fontSize: fs(16), color: colors.text },
  textarea: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white, borderRadius: radius.sm, paddingHorizontal: 14, paddingVertical: 12, fontSize: fs(16), color: colors.text, minHeight: 88, textAlignVertical: 'top' },
  moreHead: { color: colors.brand, fontWeight: '700', fontSize: fs(12), textTransform: 'uppercase', letterSpacing: 0.5 },
  hint: { color: colors.textDim, fontSize: fs(12.5), marginTop: 6, lineHeight: 18 },
  // The permit type on an edit: read back as text, because it is not a choice.
  lockedType: { color: colors.text, fontSize: fs(15), fontWeight: '600', marginTop: 4 },
  /* moved from inline styles (Styling R3) */
  spacer3: { height: spacing(3) },
  rowGap: { flexDirection: 'row', gap: 10 },
  fill: { flex: 1 },
  flex1_4: { flex: 1.4 },
  top3: { marginTop: spacing(3) },
  spacer4: { height: spacing(4) },
  onBrand: { color: colors.onBrand },
}));
