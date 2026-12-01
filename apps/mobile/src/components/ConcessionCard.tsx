import React from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { colors, radius, spacing, makeStyles, fs } from '../theme';
import { FieldLabel, Select } from './inputs';
import { DateField } from './Calendar';

/* =============================================================================
 * THE CARD BEHIND A CONCESSION.
 *
 * Two screens asked a resident whether they held a pensioner or concession card
 * with a tick and nothing else: My Account ("I am a Pensioner") and the parking
 * permit application. A tick is not something a council can check, so the
 * account one was ignored by the server and the parking one gave an officer
 * nothing to look at. This asks for what is printed on the card: which card,
 * its number, the name on it and the expiry date.
 *
 * The number is checked against the shape each card prints, so a resident who
 * types their phone number is told straight away rather than by a refusal a
 * week later. The server checks again; this is the courtesy, not the rule.
 * ===========================================================================*/

export type CardKind = { value: string; label: string; example: string; pattern: RegExp; expiry: boolean };

/** Services Australia cards carry the Customer Reference Number: nine digits and a letter. */
const CRN = /^\d{9}[A-Z]$/;

/** The two cards that make a ratepayer a pensioner for the NSW rates rebate. */
export const PENSIONER_CARDS: CardKind[] = [
  { value: 'pensioner_concession', label: 'Pensioner Concession Card', example: '123456789A', pattern: CRN, expiry: true },
  { value: 'dva_gold', label: 'DVA Gold Card (TPI, EDA or war widow)', example: 'NX123456', pattern: /^[NVQSWT][A-Z]{0,3}\d{2,6}[A-Z]?$/, expiry: false },
];

/** Every card a council concession (a parking permit fee, say) might accept. */
export const CONCESSION_CARDS: CardKind[] = [
  ...PENSIONER_CARDS,
  { value: 'health_care', label: 'Health Care Card', example: '123456789A', pattern: CRN, expiry: true },
  { value: 'seniors_health', label: 'Commonwealth Seniors Health Card', example: '123456789A', pattern: CRN, expiry: true },
  { value: 'seniors', label: 'NSW Seniors Card', example: '1234567', pattern: /^\d{5,12}$/, expiry: false },
];

export type CardDetails = { cardType: string | null; cardNumber: string; holderName: string; cardExpiry: string | null };
export const emptyCard = (): CardDetails => ({ cardType: null, cardNumber: '', holderName: '', cardExpiry: null });

const tidy = (n: string) => String(n || '').toUpperCase().replace(/[\s-]/g, '');

/** What is still missing or wrong, in the words the resident needs, or null. */
export function cardProblem(card: CardDetails, kinds: CardKind[]): string | null {
  const kind = kinds.find((k) => k.value === card.cardType);
  if (!kind) return 'Choose the card you hold.';
  const n = tidy(card.cardNumber);
  if (!n) return 'Enter the number on your card.';
  if (!kind.pattern.test(n)) return `That does not look like a ${kind.label} number. It looks like ${kind.example}.`;
  if (!card.holderName.trim()) return 'Enter the name exactly as it appears on the card.';
  if (kind.expiry && !card.cardExpiry) return 'Enter the expiry date on the card.';
  return null;
}

/** The card in one line, for a record an officer reads (the parking permit). */
export function describeCard(card: CardDetails, kinds: CardKind[]): string {
  const kind = kinds.find((k) => k.value === card.cardType);
  const exp = card.cardExpiry ? `, expires ${card.cardExpiry.split('-').reverse().join('/')}` : '';
  return `${kind?.label || card.cardType}, number ${tidy(card.cardNumber)}, name on card ${card.holderName.trim()}${exp}`;
}

/** The number as it is sent: no spaces, capitals. */
export const cardNumberToSend = tidy;

export function CardFields({ value, onChange, kinds }: { value: CardDetails; onChange: (v: CardDetails) => void; kinds: CardKind[] }) {
  const styles = useStyles();
  const kind = kinds.find((k) => k.value === value.cardType);
  const set = (patch: Partial<CardDetails>) => onChange({ ...value, ...patch });
  const n = tidy(value.cardNumber);
  const numberBad = !!kind && n.length >= kind.example.length && !kind.pattern.test(n);
  return (
    <View style={styles.box}>
      <FieldLabel required>Card</FieldLabel>
      <Select title="Card" value={value.cardType} placeholder="Choose your card"
        options={kinds.map((k) => ({ value: k.value, label: k.label }))}
        onChange={(v) => set({ cardType: v })} />

      <View style={styles.top3}>
        <FieldLabel required>Number on the card</FieldLabel>
        <TextInput accessibilityLabel="Number on the card, required" style={[styles.input, numberBad && styles.bad]}
          value={value.cardNumber} onChangeText={(t) => set({ cardNumber: t })}
          autoCapitalize="characters" autoCorrect={false} placeholder={kind ? kind.example : 'As printed on the card'}
          placeholderTextColor={colors.textDim} />
        <Text style={[styles.hint, numberBad && styles.danger]}>
          {kind
            ? (numberBad ? `That does not look right. A ${kind.label} number looks like ${kind.example}.` : `As printed on the card, for example ${kind.example}.`)
            : 'Choose the card first.'}
        </Text>
      </View>

      <View style={styles.top3}>
        <FieldLabel required>Name on the card</FieldLabel>
        <TextInput accessibilityLabel="Name on the card, required" style={styles.input}
          value={value.holderName} onChangeText={(t) => set({ holderName: t })} autoCapitalize="words"
          placeholder="Exactly as printed" placeholderTextColor={colors.textDim} />
      </View>

      <View style={styles.top3}>
        <FieldLabel required={!!kind?.expiry}>{kind && !kind.expiry ? 'Expiry date, if the card has one' : 'Expiry date'}</FieldLabel>
        <DateField label="Expiry date" value={value.cardExpiry} onChange={(d) => set({ cardExpiry: d || null })} placeholder="DD/MM/YYYY" />
      </View>
    </View>
  );
}

const useStyles = makeStyles(() => ({
  box: { borderWidth: 1, borderColor: colors.line, borderRadius: radius.sm, padding: spacing(3), marginTop: spacing(2), backgroundColor: colors.white },
  input: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white, borderRadius: radius.sm, paddingHorizontal: 14, paddingVertical: 13, fontSize: fs(16), color: colors.text },
  bad: { borderColor: colors.danger },
  hint: { color: colors.textDim, fontSize: fs(12), lineHeight: 17, marginTop: 5 },
  /* moved from inline styles (Styling R3) */
  top3: { marginTop: spacing(3) },
  danger: { color: colors.danger },
}));
