import React from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { colors, radius, spacing, type, makeStyles, fs } from '../theme';
import { CheckRow, FieldLabel, Select } from '../components/inputs';
import { DateField } from '../components/Calendar';
import { ScreenNode, FieldState } from './rules';
import { SignaturePad } from '../components/SignaturePad';

/**
 * The component registry: each metadata component `type` maps to an approved
 * React Native renderer. Placement/props/behaviour come from metadata; the code
 * here is a fixed, reusable palette. Unknown types render a safe fallback rather
 * than crashing (fail-safe requirement).
 */
export interface FieldProps {
  node: ScreenNode;
  value: any;
  onChange: (v: any) => void;
  state: FieldState;
  error?: string;
}

function labelFor(node: ScreenNode, state: FieldState) {
  if (!node.label) return null;
  return <FieldLabel required={state.required}>{node.label}</FieldLabel>;
}

/**
 * `labelFor` renders a <FieldLabel>, which is a <Text> and therefore a <div>:
 * React Native Web cannot associate it with the box below, so every field a
 * council designs in the low-code designer announced as "edit, blank" (WCAG
 * 4.1.2 / 3.3.2, Level A). The name is built from the same metadata the caption
 * is drawn from, so the two can never say different things. The error line is
 * tied on with aria-describedby and aria-invalid, the way the shared Field in
 * components/ui.tsx does it, because red text below a box is related to it only
 * by position (WCAG 1.4.1, 3.3.1).
 */
const nameOf = (node: ScreenNode, state: FieldState) =>
  node.label ? `${node.label}${state.required ? ', required' : ''}` : (node.placeholder || undefined);

const TextField = (kind: 'default' | 'email' | 'phone' | 'numeric' | 'multiline') => {
  // A factory called when the registry is built: the hook belongs inside the
  // component it returns, never here.
  return (function LowCodeTextField({ node, value, onChange, state, error }: FieldProps) {
  const styles = useStyles();
  const errId = `lc-e-${React.useId()}`;
  return (
    <View style={styles.field}>
      {labelFor(node, state)}
      <TextInput
        accessibilityLabel={nameOf(node, state)}
        aria-describedby={error ? errId : undefined}
        aria-invalid={error ? true : undefined}
        value={value ?? ''}
        onChangeText={onChange}
        editable={!state.readonly}
        placeholder={node.placeholder || node.helpText || ''}
        placeholderTextColor={colors.textDim}
        keyboardType={kind === 'email' ? 'email-address' : kind === 'phone' ? 'phone-pad' : kind === 'numeric' ? 'numeric' : 'default'}
        autoCapitalize={kind === 'email' ? 'none' : 'sentences'}
        multiline={kind === 'multiline'}
        style={[kind === 'multiline' ? styles.textarea : styles.input, state.readonly && styles.readonly, !!error && styles.errBorder]}
      />
      {!!error && <Text nativeID={errId} accessibilityLiveRegion="polite" style={styles.err}>{error}</Text>}
    </View>
  );
});
};

const SelectField = ({ node, value, onChange, state, error }: FieldProps) => {
  const styles = useStyles();
  return ((
  <View style={styles.field}>
    {labelFor(node, state)}
    <Select label={nameOf(node, state)} value={value ?? null} options={(node.options || []).map((o) => ({ value: o, label: o }))} onChange={onChange} placeholder={node.placeholder || 'Choose…'} />
    {!!error && <Text style={styles.err}>{error}</Text>}
  </View>
));
};

/** A `date` component is a date, not a sentence. It used to fall through to the
 *  plain text renderer, so a designer who placed a date on a form got a free
 *  text box: the web runtime rendered a real date input for the same metadata
 *  and the two disagreed about what had been collected. */
const DatePickerField = ({ node, value, onChange, state, error }: FieldProps) => {
  const styles = useStyles();
  return ((
  <View style={styles.field}>
    {labelFor(node, state)}
    <DateField label={nameOf(node, state)} value={value ?? null} onChange={onChange} placeholder={node.placeholder || 'Choose a date'} allowPast />
    {!!error && <Text style={styles.err}>{error}</Text>}
  </View>
));
};

const CheckboxField = ({ node, value, onChange, error }: FieldProps) => {
  const styles = useStyles();
  return ((
  <View style={styles.field}>
    <CheckRow label={node.label || ''} value={!!value} onChange={onChange} />
    {!!error && <Text style={styles.err}>{error}</Text>}
  </View>
));
};

/** Field renderers (interactive). */
export const FIELD_REGISTRY: Record<string, React.FC<FieldProps>> = {
  text: TextField('default'),
  textarea: TextField('multiline'),
  number: TextField('numeric'),
  currency: TextField('numeric'),
  date: DatePickerField,
  email: TextField('email'),
  phone: TextField('phone'),
  select: SelectField,
  radio: SelectField,
  checkbox: CheckboxField,
  /* Build 45 (FRM-05): drawn with a finger or typed, with the resident's agreement. */
  signature: ({ node, value, onChange, error }) => <SignaturePad label={node.label || 'Signature'} value={value || null} onChange={onChange} error={error} />,
};

/** Static (non-input) renderers. */
export const STATIC_REGISTRY: Record<string, React.FC<{ node: ScreenNode }>> = {
  heading: ({ node }) => { const styles = useStyles(); return <Text style={styles.heading}>{node.text || node.title}</Text>; },
  static: ({ node }) => { const styles = useStyles(); return <Text style={styles.static}>{node.text}</Text>; },
  divider: () => { const styles = useStyles(); return <View style={styles.divider} />; },
};

export const CONTAINER_TYPES = ['screen', 'section', 'row', 'column', 'grid', 'tabs', 'card'];

const useStyles = makeStyles(() => ({
  field: { marginBottom: spacing(3) },
  input: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white, borderRadius: radius.sm, paddingHorizontal: 14, paddingVertical: 13, fontSize: fs(16), color: colors.text },
  textarea: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white, borderRadius: radius.sm, paddingHorizontal: 14, paddingVertical: 12, fontSize: fs(16), color: colors.text, minHeight: 96, textAlignVertical: 'top' },
  readonly: { backgroundColor: colors.bg, color: colors.textDim },
  errBorder: { borderColor: colors.danger },
  err: { color: colors.danger, fontSize: fs(12), marginTop: 4 },
  heading: { ...type.h2, color: colors.text, marginBottom: spacing(1) },
  static: { color: colors.textDim, fontSize: fs(14), lineHeight: 20, marginBottom: spacing(2) },
  divider: { height: 1, backgroundColor: colors.line, marginVertical: spacing(3) },
}));
