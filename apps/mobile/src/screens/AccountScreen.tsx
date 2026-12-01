import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '../components/icons';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, spacing, type, makeStyles, fs } from '../theme';
import { Banner, Loading } from '../components/ui';
import { CheckRow, FieldLabel, PillButton, PillRow, Select } from '../components/inputs';
import { Screen } from '../components/Screen';
import { portal } from '../api/portal';
import { AccountField, ConcessionStatus, PortalAccount, PortalProperty } from '../api/types';
import { DateField } from '../components/Calendar';
import { CardFields, PENSIONER_CARDS, cardNumberToSend, cardProblem, emptyCard, type CardDetails } from '../components/ConcessionCard';
import { useAuth } from '../auth/AuthContext';
import { PhoneField } from '../components/PhoneField';
import { LanguageChoice } from '../components/LanguageChoice';
import type { AppScreenProps } from '../navigation/types';

const parseBool = (v: any) => v === true || ['true', 'yes', 'y', '1', 'on'].includes(String(v).trim().toLowerCase());

const TITLES = [
  { value: 'MR', label: 'Mr' },
  { value: 'MRS', label: 'Mrs' },
  { value: 'MS', label: 'Ms' },
  { value: 'MISS', label: 'Miss' },
  { value: 'DR', label: 'Dr' },
];

export function AccountScreen({ navigation }: AppScreenProps<'Account'>) {
  const styles = useStyles();
  const { refreshAccount, signOut, isModuleOn } = useAuth();
  const [acc, setAcc] = useState<PortalAccount | null>(null);
  const [customFields, setCustomFields] = useState<AccountField[]>([]);
  const [customVals, setCustomVals] = useState<Record<string, any>>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);

  const load = useCallback(async () => {
    try {
      const [a, cf] = await Promise.all([portal.account(), portal.accountFields().catch(() => ({ fields: [] }))]);
      setAcc(a);
      const fields = (cf.fields || []).slice().sort((x, y) => x.displayOrder - y.displayOrder);
      setCustomFields(fields);
      setCustomVals({ ...(a.customData || {}) });
    }
    catch (e: any) { setMsg({ kind: 'error', text: e?.message || 'Could not load your account.' }); }
    finally { setLoading(false); }
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  const set = (patch: Partial<PortalAccount>) => setAcc((a) => (a ? { ...a, ...patch } : a));
  const setCustom = (code: string, val: any) => setCustomVals((v) => ({ ...v, [code]: val }));

  /**
   * The first thing that would stop this save going through, in the words the
   * resident needs, or null.
   *
   * The screen has always marked these fields required and never checked any of
   * them. Clearing one wiped the name or the email address the council holds —
   * and with no email address the resident's email notifications stop arriving
   * with nothing anywhere to explain why. The staff-designed custom fields are
   * checked for the opposite reason: the save validates every one it is sent
   * against the council's own metadata and refuses the WHOLE save when a
   * mandatory one is blank, so an unmarked, unchecked field turned an unrelated
   * change of phone number into a Save button that could not succeed.
   */
  const firstProblem = (): string | null => {
    if (!acc) return null;
    if (!String(acc.firstName || '').trim()) return 'Enter your first name.';
    if (!String(acc.lastName || '').trim()) return 'Enter your last name.';
    if (!String(acc.email || '').trim()) return 'Enter your email address — the council needs a way to reach you.';
    for (const f of ordered) {
      if (f.readonly || !f.required) continue;
      const v = customVals[f.code];
      const empty = v == null || String(v).trim() === '' || (f.dataType === 'boolean' && !parseBool(v));
      if (empty) return `${f.label} is required.`;
    }
    return null;
  };

  // Saves and returns to the previous screen. It used to take a `thenClose`
  // flag whose `false` branch showed "Your details have been saved" and stayed
  // put — but the only caller is "Save & Close", so that branch was unreachable
  // code implying a second button that does not exist.
  const save = async () => {
    if (!acc) return;
    setMsg(null);
    const problem = firstProblem();
    if (problem) { setMsg({ kind: 'error', text: problem }); return; }
    setBusy(true);
    try {
      const custom: Record<string, any> = {};
      for (const f of customFields) if (!f.readonly) custom[f.code] = customVals[f.code] ?? null;
      const updated = await portal.updateAccount({
        titleCode: acc.titleCode ?? null,
        firstName: acc.firstName ?? null,
        middleNames: acc.middleNames ?? null,
        lastName: acc.lastName ?? null,
        phone: acc.phone ?? null,
        mobile: acc.mobile ?? null,
        email: acc.email ?? null,
        receiveEmailNotifications: !!acc.receiveEmailNotifications,
        ...(gstField ? { businessName: gstOn ? ((acc as any).businessName ?? null) : undefined } : {}),
        ...(customFields.length ? { custom } : {}),
      });
      setAcc(updated);
      setCustomVals({ ...(updated.customData || {}) });
      await refreshAccount();
      navigation.goBack();
    } catch (e: any) {
      setMsg({ kind: 'error', text: e?.message || 'Could not save your details.' });
    } finally {
      setBusy(false);
    }
  };

  /* ---- DETAILS THAT COME AS A SET (crm-2026-11-05c) -----------------------
     "Registered for GST" asks for the ABN and the business names once ticked,
     and a driver licence number asks for its state and expiry once entered.
     Each follow-up field sits directly under the one that opens it, whatever
     order the fields were given in the designer, and is hidden until then. */
  const gstField = customFields.find((f) => /^gst(_registered)?$/i.test(f.code) || /gst/i.test(f.code));
  const isGstDep = (f: AccountField) => /^abn$/i.test(f.code) || /^entity_name$/i.test(f.code);
  const licField = customFields.find((f) => /licen[cs]e/i.test(f.code) && !/state|expir/i.test(f.code));
  const isLicDep = (f: AccountField) => /licen[cs]e/i.test(f.code) && /state|expir/i.test(f.code);
  const gstOn = !!gstField && parseBool(customVals[gstField.code]);
  const licOn = !!licField && String(customVals[licField.code] ?? '').trim() !== '';
  const ordered: AccountField[] = (() => {
    const out: AccountField[] = [];
    for (const f of customFields) {
      if ((gstField && isGstDep(f)) || (licField && isLicDep(f))) continue;
      out.push(f);
      /* ABN first, then the trading name (drawn with it), then the entity name. */
      if (gstField && f.code === gstField.code && gstOn) out.push(...customFields.filter(isGstDep)
        .sort((a, b) => (/^abn$/i.test(a.code) ? 0 : 1) - (/^abn$/i.test(b.code) ? 0 : 1))
        .map((d) => ({ ...d, required: d.required || /^abn$/i.test(d.code) })));
      /* The state of issue and the expiry date are always shown with the
         licence number (9 November testing notes), and become required once
         a number is entered. */
      if (licField && f.code === licField.code) out.push(...customFields.filter(isLicDep).map((d) => ({ ...d, required: licOn || d.required })));
    }
    /* THE LICENCE SITS IN "IDENTIFICATION", ABOVE THE DATE OF BIRTH (11
       November, Changes for Claude v1: "Licence Number should be above the
       Date of Birth. The heading should remain as Identification. The LICENCE
       heading should be removed"). The licence number and its follow-ups are
       drawn in the section the date of birth is in (Identification when there
       is no date of birth), directly above it, whatever section or order they
       were given in the designer, so they never form a section of their own. */
    const dob = out.find((f) => /(^|_)(dob|date_of_birth|birth_?date)$/i.test(f.code) || /date of birth/i.test(f.label || ''));
    const isLicBlock = (f: AccountField) => !!licField && (f.code === licField.code || isLicDep(f));
    const block = out.filter(isLicBlock);
    if (!block.length) return out;
    const idGroup = dob?.fieldGroup || 'Identification';
    const rest = out.filter((f) => !isLicBlock(f));
    const moved = block.map((f) => ({ ...f, fieldGroup: idGroup }));
    const at = dob ? rest.indexOf(dob) : rest.findIndex((f) => (f.fieldGroup || '') === idGroup);
    if (at < 0) return [...rest, ...moved];
    return [...rest.slice(0, at), ...moved, ...rest.slice(at)];
  })();

  /* ABN Lookup: the check digit always, the register when the council has it on. */
  const abnCode = customFields.find((f) => /^abn$/i.test(f.code))?.code;
  const abnVal = abnCode ? String(customVals[abnCode] ?? '') : '';
  const entityVal = String(customVals['entity_name'] ?? '');
  const [abnNote, setAbnNote] = useState<{ text: string; warn: boolean } | null>(null);
  const [abnMatches, setAbnMatches] = useState<Array<{ abn: string; name: string; state?: string | null }>>([]);
  useEffect(() => {
    const d = abnVal.replace(/\D/g, '');
    if (!gstOn || d.length < 11) { setAbnNote(null); return; }
    if (!abnChecksum(d)) { setAbnNote({ text: 'This is not a valid ABN. Check the eleven digits.', warn: true }); return; }
    let live = true;
    setAbnNote({ text: 'Checking…', warn: false });
    portal.abnLookup(d).then((r) => {
      if (!live) return;
      if (!r.configured) { setAbnNote({ text: 'A valid ABN.', warn: false }); return; }
      if (!r.found) { setAbnNote({ text: r.message || 'This ABN was not found on the register.', warn: true }); return; }
      setAbnNote({ text: `${r.entityName || 'Found'}${r.businessName ? `, trading as ${r.businessName}` : ''}${r.message ? `. ${r.message}` : ''}`, warn: !!r.message });
      if (r.entityName && !String(customVals['entity_name'] ?? '').trim()) setCustom('entity_name', r.entityName);
      if ((r.businessName || r.entityName) && !String((acc as any)?.businessName ?? '').trim()) set({ businessName: r.businessName || r.entityName } as any);
    }).catch((e: any) => { if (live) setAbnNote({ text: e?.message || 'The register could not be asked just now.', warn: true }); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [abnVal, gstOn]);
  useEffect(() => {
    const n = entityVal.trim();
    if (!gstOn || abnVal.replace(/\D/g, '').length || n.length < 3) { setAbnMatches([]); return; }
    let live = true;
    portal.abnSearch(n).then((r) => { if (live) setAbnMatches(r.configured ? r.results.slice(0, 5) : []); }).catch(() => { if (live) setAbnMatches([]); });
    return () => { live = false; };
  }, [entityVal, abnVal, gstOn]);

  // Custom fields grouped into their sections, in the order staff arranged them.
  const groups: Array<[string, AccountField[]]> = (() => {
    const order: string[] = []; const map = new Map<string, AccountField[]>();
    for (const f of ordered) {
      const s = f.fieldGroup || 'Additional information';
      if (!map.has(s)) { map.set(s, []); order.push(s); }
      map.get(s)!.push(f);
    }
    return order.map((s) => [s, map.get(s)!] as [string, AccountField[]]);
  })();

  // Staff-designed fields are drawn with the rules staff gave them: the required
  // marker, the council's own hint, and the length the save will accept. Drawing
  // them all identically hid the one thing that decides whether Save works.
  const renderCustom = (f: AccountField) => {
    const hint = f.helpText ? <Text key={`${f.code}-hint`} style={styles.fieldHint}>{f.helpText}</Text> : null;
    /* THE ABN, ABOVE THE BUSINESS NAME (9 November testing notes). Checked as it
       is typed; once the register has it, the trading name and the entity name
       fill in where they are still blank. */
    if (/^abn$/i.test(f.code) && gstOn) {
      return (
        <View key={f.code}>
          <Input label={f.label} required={f.required} value={customVals[f.code] == null ? '' : String(customVals[f.code])}
            onChangeText={(v) => setCustom(f.code, v)} keyboardType="numeric" maxLength={f.maxLength ?? 14} editable={!f.readonly} />
          {abnNote ? <Text style={[styles.fieldHint, abnNote.warn && styles.danger]} accessibilityLiveRegion="polite">{abnNote.text}</Text> : hint}
          <Input label="Business or trading name" value={acc?.businessName || ''} onChangeText={(v) => set({ businessName: v } as any)} />
        </View>
      );
    }
    if (/^entity_name$/i.test(f.code) && gstOn && abnMatches.length > 0) {
      return (
        <View key={f.code}>
          <Input label={f.label} required={f.required} value={customVals[f.code] == null ? '' : String(customVals[f.code])} onChangeText={(v) => setCustom(f.code, v)} maxLength={f.maxLength ?? undefined} />
          <Text style={styles.fieldHint}>On the Australian Business Register:</Text>
          {abnMatches.map((m) => (
            <Pressable key={m.abn + m.name} accessibilityRole="button" accessibilityLabel={`Use ${m.name}, ABN ${m.abn}`}
              onPress={() => { setCustom('abn', m.abn); setCustom(f.code, m.name); setAbnMatches([]); }} style={styles.abnMatch}>
              <Text style={styles.abnMatchText}>{m.name} · ABN {m.abn}{m.state ? ` · ${m.state}` : ''}</Text>
            </Pressable>
          ))}
        </View>
      );
    }
    if (f.options && f.options.length) {
      return (
        <View key={f.code}>
          <Select title={f.required ? `${f.label} *` : f.label} value={customVals[f.code] ?? null} options={f.options.map((o) => ({ value: o.code, label: o.label }))} onChange={(v) => setCustom(f.code, v)} placeholder={`Select ${f.label.toLowerCase()}`} />
          {hint}
        </View>
      );
    }
    if (f.dataType === 'boolean') {
      return (
        <View key={f.code} style={styles.top1}>
          <CheckRow label={f.label} value={parseBool(customVals[f.code])} onChange={(v) => setCustom(f.code, v)} />
          {hint}
        </View>
      );
    }
    if (f.dataType === 'date') return (
      <View key={f.code} style={styles.top2}>
        <FieldLabel required={f.required}>{f.label}</FieldLabel>
        {f.readonly
          ? <Text style={styles.fieldText}>{customVals[f.code] ? String(customVals[f.code]).slice(0, 10).split('-').reverse().join('/') : 'Not given'}</Text>
          : <DateField label={f.label} value={customVals[f.code] ? String(customVals[f.code]).slice(0, 10) : null} onChange={(v) => setCustom(f.code, v || null)} placeholder="DD/MM/YYYY" allowPast />}
        {hint}
      </View>
    );
    return (
      <View key={f.code}>
        <Input label={f.label} required={f.required}
          value={customVals[f.code] == null ? '' : String(customVals[f.code])}
          onChangeText={(v) => setCustom(f.code, v)}
          editable={!f.readonly}
          maxLength={f.maxLength ?? undefined}
          keyboardType={f.dataType === 'number' ? 'numeric' : 'default'}
        />
        {hint}
      </View>
    );
  };

  /**
   * This button used to be labelled "Delete Account" and deleted nothing.
   *
   * Its panel's only two actions were, and still are, Cancel and Sign out —
   * because closing a council account is a verified, staff-side process, which
   * the panel itself says. A resident who tapped "Delete Account" expecting
   * their data to be erased was signed out instead and left with no idea
   * whether anything had happened. The label now says what the button does; the
   * panel explains how an account is actually closed.
   */
  const confirmSignOut = () => setConfirmClose(true);

  if (loading) {
    return (
      <Screen title="Account Details" scroll={false}>
        <Loading label="Loading your account…" />
      </Screen>
    );
  }

  return (
    <Screen footerNote={<Banner kind={msg?.kind || 'error'}>{msg?.text}</Banner>}
      title="Account Details"
      footer={
        <View style={styles.footerRow}>
          <FooterBtn label="Close" onPress={() => navigation.goBack()} />
          <FooterBtn label="Save & Close" onPress={save} busy={busy} flexGrow={1.3} />
          <FooterBtn label="Sign Out" onPress={confirmSignOut} />
        </View>
      }
    >
      {/* Direct Debit and Hardship are My Rates screens reached from here, and every
          endpoint behind them is refused when the council has My Rates switched off.
          They are hidden with the module rather than left as two shortcuts to an
          error message. */}
      {/* 22: the language you see the app in, saved on your account. */}
      <LanguageChoice signedIn />
      <PillRow style={styles.bottom3}>
        <PillButton title="Change Password" onPress={() => navigation.navigate('ChangePassword')} />
        <PillButton title="Sign-in & Security" onPress={() => navigation.navigate('Security')} />
        {/* 21b: asking the council for information it holds. A right, so not behind a module switch. */}
        <PillButton title="Information access" onPress={() => navigation.navigate('InfoAccess')} />
        <PillButton title="Documents to sign" onPress={() => navigation.navigate('Signing')} />
        {/* 21c: a claim against the council. A right, so not behind a module switch. */}
        <PillButton title="Claims against the council" onPress={() => navigation.navigate('Claims')} />
        {/* 24: your own personal information. A right, so not behind a module switch. */}
        <PillButton title="Personal information" onPress={() => navigation.navigate('PersonalInfo')} />
        {isModuleOn('rates') && <PillButton title="Direct Debit" onPress={() => navigation.navigate('DirectDebit')} />}
        {isModuleOn('rates') && <PillButton title="Hardship Application" onPress={() => navigation.navigate('Hardship')} />}
        {/* 24: the rating category of the land, and the council's own rebates. */}
        {isModuleOn('rates') && <PillButton title="Rating category" onPress={() => navigation.navigate('RatingCategory')} />}
        {isModuleOn('rates') && <PillButton title="Rate rebates" onPress={() => navigation.navigate('RateRebates')} />}
      </PillRow>


      {confirmClose && (
        <View style={styles.confirm}>
          <Text style={styles.confirmText}>
            Sign out of the app on this device? You’ll need your email address and password to sign back in.
          </Text>
          <Text style={styles.confirmNote}>
            Looking to close your account for good? That has to be done by the council, because they need to confirm
            it’s really you first — contact them and they’ll take care of it.
          </Text>
          <PillRow style={styles.pillRowTopBottom}>
            <PillButton title="Cancel" onPress={() => setConfirmClose(false)} />
            <PillButton title="Sign out" onPress={() => signOut()} />
          </PillRow>
        </View>
      )}

      <Select value={acc?.titleCode ?? null} options={TITLES} onChange={(v) => set({ titleCode: v })} placeholder="Title" />

      <Input label="First Name" required value={acc?.firstName || ''} onChangeText={(v) => set({ firstName: v })} />
      <Input label="Middle Names" value={acc?.middleNames || ''} onChangeText={(v) => set({ middleNames: v })} />
      <Input label="Last Name" required value={acc?.lastName || ''} onChangeText={(v) => set({ lastName: v })} />
      <PhoneField label="Phone" kind="phone" value={acc?.phone || ''} onChange={(v) => set({ phone: v })} />
      {/* Not marked required, because it is not: the save has never insisted on a
          mobile number and plenty of residents do not have one. It earns its place
          by being what text-message notifications need, so the screen says that
          rather than putting a star on a rule nobody enforces. */}
      <PhoneField label="Mobile" kind="mobile" value={acc?.mobile || ''} onChange={(v) => set({ mobile: v })}
        hint="Needed if you want the council to text you about anything." />
      <Input label="Email" required value={acc?.email || ''} onChangeText={(v) => set({ email: v })} autoCapitalize="none" keyboardType="email-address" />

      <View style={styles.spacer2} />
      <CheckRow label="Receive email notifications" value={!!acc?.receiveEmailNotifications} onChange={(v) => set({ receiveEmailNotifications: v })} />
      <Text style={styles.fieldHint}>
        Turning this off stops every email from the council. You’ll still see everything in the app, and you can
        choose category by category under Notification Settings.
      </Text>
      <PensionerConcession />

      {/* Custom fields an authorised staff member added, grouped by section. */}
      {groups.map(([section, fs]) => (
        <View key={section} style={styles.top4}>
          <Text style={styles.sectionHead}>{section.toUpperCase()}</Text>
          {fs.map(renderCustom)}
        </View>
      ))}

      {/* THERE IS NO COUNCIL STAFF DOOR ON THIS SCREEN ANY MORE.
          There was one: a "Council staff" link, shown to every signed-in
          resident with no gate at all, which opened a staff sign-in and, on
          success, stored a full platform.app_session in this device's
          localStorage and drew a "Design this screen" button. Two things were
          wrong with it and the second is the serious one. A resident app must
          not offer a staff door at all, discreet or otherwise. And the staff
          token outlived resident sign-out, so on a shared counter tablet or a
          library terminal the next resident to sign in saw the officer's name,
          got the designer, and could read a live staff bearer token out of
          browser storage and use it against the whole staff API for the rest of
          its twelve hours.
          The field designer it existed for already lives in the staff web app,
          which is where a staff tool belongs. db/residentboundarytest.js now
          fails the build if anything resembling a staff call, a staff screen or
          a second credential key comes back into this app. */}
    </Screen>
  );
}

/* =============================================================================
 * THE PENSIONER CONCESSION, ASKED FOR PROPERLY.
 *
 * This was a tick, "I am a Pensioner", and the server has ignored it ever since
 * the concession stopped being something a resident could grant themselves: a
 * resident ticked it, pressed Save, and believed they had applied, and the
 * council never knew. Now the resident gives the card the council needs to
 * check, and is told where it stands: being checked, approved, or not approved
 * and why. It is sent on its own, not with Save and Close, because it is an
 * application to the council rather than a change to the resident's details.
 * ===========================================================================*/
function PensionerConcession() {
  const styles = useStyles();
  const [st, setSt] = useState<ConcessionStatus | null>(null);
  const [props, setProps] = useState<PortalProperty[]>([]);
  const [applying, setApplying] = useState(false);
  const [card, setCard] = useState<CardDetails>(emptyCard());
  const [propertyId, setPropertyId] = useState<string | null>(null);
  const [declared, setDeclared] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);

  useFocusEffect(useCallback(() => {
    portal.concession().then(setSt).catch(() => setSt({ isPensioner: false, claim: null }));
    portal.properties().then((p) => setProps(p || [])).catch(() => setProps([]));
  }, []));
  useEffect(() => { if (!propertyId && props.length === 1) setPropertyId(props[0].propertyId); }, [props, propertyId]);

  const send = async () => {
    setNote(null);
    const problem = cardProblem(card, PENSIONER_CARDS)
      || (props.length > 1 && !propertyId ? 'Choose the property the concession is for.' : null)
      || (!declared ? 'Please confirm the details are true and that the council may check them.' : null);
    if (problem) { setNote({ kind: 'error', text: problem }); return; }
    setBusy(true);
    try {
      const r = await portal.submitConcession({ cardType: card.cardType!, cardNumber: cardNumberToSend(card.cardNumber), holderName: card.holderName.trim(),
        cardExpiry: card.cardExpiry || null, propertyId, declared: true });
      setSt(r); setApplying(false); setCard(emptyCard()); setDeclared(false);
      setNote({ kind: 'success', text: 'Sent. The council will check your card and let you know.' });
    } catch (e: any) {
      setNote({ kind: 'error', text: e?.message || 'Your card could not be sent.' });
    } finally { setBusy(false); }
  };
  const withdraw = async () => {
    if (!st?.claim) return;
    setBusy(true); setNote(null);
    try { setSt(await portal.withdrawConcession(st.claim.id)); }
    catch (e: any) { setNote({ kind: 'error', text: e?.message || 'Could not withdraw it.' }); }
    finally { setBusy(false); }
  };

  const claim = st?.claim;
  const sentOn = (d?: string | null) => (d ? new Date(d).toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric' }) : '');
  return (
    <View style={styles.top4}>
      <Text style={styles.sectionHead}>PENSIONER CONCESSION</Text>
      {note && <Banner kind={note.kind}>{note.text}</Banner>}
      {st?.isPensioner ? (
        <Text style={styles.fieldText}>The council has your pensioner concession on record.
          {claim?.status === 'approved' && claim.cardNumber ? ` ${claim.cardLabel} ending ${claim.cardNumber.slice(-4)}.` : ''}</Text>
      ) : claim?.status === 'submitted' ? (
        <>
          <Text style={styles.fieldText}>
            You sent your {claim.cardLabel} (ending {String(claim.cardNumber || '').slice(-4)}) on {sentOn(claim.submittedAt)}
            {claim.propertyAddress ? ` for ${claim.propertyAddress}` : ''}. The council is checking it and will let you know.
          </Text>
          <PillRow style={styles.top2}><PillButton title={busy ? 'Withdrawing…' : 'Withdraw it'} onPress={busy ? undefined : withdraw} /></PillRow>
        </>
      ) : (
        <>
          {claim?.status === 'declined' && (
            <Text style={styles.fieldText}>The council could not approve the card you sent on {sentOn(claim.submittedAt)}{claim.decisionNote ? `: ${claim.decisionNote}` : '.'} You can send it again below.</Text>
          )}
          <CheckRow label="I am a pensioner and want the pensioner concession on my rates" value={applying} onChange={setApplying} />
          {applying && (
            <>
              <Text style={styles.fieldHint}>The council checks the card before the concession is applied. Have it with you.</Text>
              <CardFields value={card} onChange={setCard} kinds={PENSIONER_CARDS} />
              {props.length > 1 && (
                <View style={styles.top3}>
                  <FieldLabel required>Which property is it for</FieldLabel>
                  <Select title="Which property is it for" value={propertyId} onChange={setPropertyId} placeholder="Choose your property"
                    options={props.map((p) => ({ value: p.propertyId, label: p.address || p.propertyNumber || 'Property' }))} />
                </View>
              )}
              {props.length === 1 && <Text style={styles.fieldHint}>For {props[0].address}.</Text>}
              <CheckRow label="The details are true, and the council may check them with Services Australia or DVA." value={declared} onChange={setDeclared} />
              <PillRow style={styles.top2}><PillButton title={busy ? 'Sending…' : 'Send my card to the council'} onPress={busy ? undefined : send} /></PillRow>
            </>
          )}
        </>
      )}
    </View>
  );
}

function Input({ label, required, ...rest }: React.ComponentProps<typeof TextInput> & { label: string; required?: boolean }) {
  const styles = useStyles();
  return (
    <View style={styles.top2}>
      <FieldLabel required={required}>{label}</FieldLabel>
      {/* The FieldLabel above is a <Text> sitting over the box with nothing
          tying the two together, so every field on My Account — name, email,
          phone, postal address — announced as "edit, blank". Naming the input
          directly is what an audit tool and a screen reader both look for
          (WCAG 4.1.2 / 3.3.2, Level A). */}
      <TextInput
        accessibilityLabel={`${label}${required ? ', required' : ''}`}
        placeholderTextColor={colors.textDim} style={styles.input} {...rest} />
    </View>
  );
}

/**
 * The three footer actions. They are <Text onPress> rather than real buttons
 * because they have to shrink to fit three labels across a narrow phone — but a
 * bare <Text> is announced to a screen reader as a run of text, so somebody
 * using VoiceOver or TalkBack was never told these were tappable at all. The
 * role and the label say so explicitly.
 */
function FooterBtn({ label, onPress, busy, flexGrow = 1 }: { label: string; onPress: () => void; busy?: boolean; flexGrow?: number }) {
  const styles = useStyles();
  return (
    <Text
      accessibilityRole="button"
      accessibilityLabel={label}
      // aria-* written out beside accessibilityState, which react-native-web
      // maps no part of: while this was busy it announced as an ordinary
      // available button that did nothing when pressed (WCAG 4.1.2).
      accessibilityState={{ disabled: !!busy, busy: !!busy }}
      aria-disabled={busy ? true : undefined}
      aria-busy={busy ? true : undefined}
      onPress={busy ? undefined : onPress}
      style={[styles.footBtn, { flexGrow }]}
      numberOfLines={1}
    >
      {busy ? '…' : label}
    </Text>
  );
}

/** Eleven digits whose weighted sum is divisible by 89, as the ATO defines it. */
function abnChecksum(d: string): boolean {
  if (!/^\d{11}$/.test(d)) return false;
  const w = [10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19];
  const n = d.split('').map(Number); n[0] -= 1;
  return n.reduce((t, x, i) => t + x * w[i], 0) % 89 === 0;
}

const useStyles = makeStyles(() => ({
  abnMatch: { borderWidth: 1, borderColor: colors.line, borderRadius: radius.md, padding: spacing(2), marginTop: spacing(1), backgroundColor: colors.card },
  abnMatchText: { color: colors.text, fontSize: fs(14) },
  input: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white, borderRadius: radius.sm, paddingHorizontal: 14, paddingVertical: 13, fontSize: fs(16), color: colors.text },
  footerRow: { flexDirection: 'row', gap: 8, alignItems: 'stretch' },
  /* 44 HIGH. Close, Save & Close and Sign Out all measured 41, and two of them
     are the only way off this screen with the resident's changes kept. A <Text>
     with a role rather than a Pressable, so the height has to come from the line
     box: lineHeight 18 plus 13 of padding either side reaches 44 exactly. */
  footBtn: { flexBasis: 0, textAlign: 'center', backgroundColor: colors.brand, color: colors.onBrand, fontWeight: '700', fontSize: fs(13), lineHeight: 18, minHeight: 44, overflow: 'hidden', borderRadius: radius.sm, paddingVertical: 13, paddingHorizontal: 6 },
  sectionHead: { ...(type.label as any), color: colors.brand, letterSpacing: 0.6, marginBottom: spacing(1) },
  fieldHint: { color: colors.textDim, fontSize: fs(12), lineHeight: 17, marginTop: 5 },
  fieldText: { color: colors.text, fontSize: fs(14), lineHeight: 20, marginBottom: spacing(2) },
  confirm: { borderWidth: 1, borderColor: colors.danger, borderRadius: radius.sm, padding: spacing(3), marginBottom: spacing(3), backgroundColor: colors.dangerBg },
  confirmText: { color: colors.text, fontSize: fs(13.5), lineHeight: 19 },
  confirmNote: { color: colors.textDim, fontSize: fs(12.5), lineHeight: 18, marginTop: spacing(2) },
  /* moved from inline styles (Styling R3) */
  danger: { color: colors.danger },
  top1: { marginTop: spacing(1) },
  top2: { marginTop: spacing(2) },
  bottom3: { marginBottom: spacing(3) },
  pillRowTopBottom: { marginTop: spacing(2), marginBottom: 0 },
  spacer2: { height: spacing(2) },
  top4: { marginTop: spacing(4) },
  top3: { marginTop: spacing(3) },
}));
