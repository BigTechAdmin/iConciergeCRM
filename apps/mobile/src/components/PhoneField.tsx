import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, radius, spacing, makeStyles, fs } from '../theme';
import { Field } from './ui';

/* =============================================================================
 * PHONE NUMBERS IN INTERNATIONAL FORM (crm-2026-11-05c).
 *
 * The SMS gateway takes +61 numbers, so every mobile and phone box shows the
 * number that way as it is typed: 0408698939 becomes +61 408 698 939, and
 * 0293917172 becomes +61 2 9391 7172. The server stores the same shape (see
 * apps/api/src/common/phone.ts) and refuses a number that is not complete,
 * so the box and the record never disagree. Rubbing out is left alone, and an
 * overseas number typed with its own + prefix is kept as typed.
 * ========================================================================== */
export function formatPhoneTyping(raw: string, kind: 'mobile' | 'phone'): string {
  const s = String(raw || '');
  const digits = s.replace(/\D/g, '');
  if (!digits) return s.startsWith('+') ? '+' : '';
  if (s.trim().startsWith('+') && !digits.startsWith('61')) return '+' + digits.slice(0, 15);
  let n = digits.startsWith('61') ? digits.slice(2) : digits.startsWith('0') ? digits.slice(1) : digits;
  n = n.slice(0, 9);
  const groups = (sizes: number[]) => { const out: string[] = []; let i = 0; for (const z of sizes) { if (i >= n.length) break; out.push(n.slice(i, i + z)); i += z; } return out.join(' '); };
  let body: string;
  if (kind === 'mobile' || n.startsWith('4')) body = groups([3, 3, 3]);
  else if (n.startsWith('1')) body = groups(n.startsWith('13') && !/^1[38]00/.test(n) ? [2, 4] : [4, 3, 3]);
  else body = groups([1, 4, 4]);
  return `+61 ${body}`.trimEnd();
}

export function PhoneField({ label, kind, value, onChange, required, hint }: {
  label: string; kind: 'mobile' | 'phone'; value: string; onChange: (v: string) => void; required?: boolean; hint?: string;
}) {
  const styles = useStyles();
  return (
    <>
      <Field label={label} required={required} value={value || ''}
        onChangeText={(t) => onChange(t.length > (value || '').length ? formatPhoneTyping(t, kind) : t)}
        onBlur={() => { if (value && /\d/.test(value)) onChange(formatPhoneTyping(value, kind)); }}
        keyboardType="phone-pad" autoComplete="tel"
        placeholder={kind === 'mobile' ? '+61 400 000 000' : '+61 2 0000 0000'} />
      {!!hint && <Text style={styles.hint}>{hint}</Text>}
    </>
  );
}

/* =============================================================================
 * AN ADDRESS, OFFERED AS YOU TYPE (crm-2026-11-05c).
 *
 * At sign-up there was no list at all, so a resident had to type the whole
 * address and hope it matched. This box offers the council's own formatted
 * addresses after three characters. `search` is passed in so the same box can
 * use the signed-out search at sign-up and the signed-in one elsewhere.
 * ========================================================================== */
export function AddressTypeahead({ label, value, onChange, search, placeholder }: {
  label: string; value: string; onChange: (v: string) => void;
  search: (q: string) => Promise<string[]>; placeholder?: string;
}) {
  const styles = useStyles();
  const [items, setItems] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const req = useRef(0);
  const timer = useRef<any>(null);
  useEffect(() => {
    const q = String(value || '').trim();
    if (timer.current) clearTimeout(timer.current);
    if ((picked && q.toLowerCase() === picked.toLowerCase()) || q.length < 3) { setItems([]); setLoading(false); return; }
    const mine = ++req.current; setLoading(true);
    timer.current = setTimeout(async () => {
      try { const r = await search(q); if (mine === req.current) setItems(Array.isArray(r) ? r : []); }
      catch { if (mine === req.current) setItems([]); }
      finally { if (mine === req.current) setLoading(false); }
    }, 300);
    return () => { if (timer.current) clearTimeout(timer.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return (
    <View>
      <Field label={label} value={value} onChangeText={onChange} placeholder={placeholder} autoComplete="street-address" />
      {loading && <ActivityIndicator size="small" color={colors.brand} style={styles.spinnerTopBottom} />}
      {!loading && items.length > 0 && (
        <View style={styles.list} accessibilityLabel="Matching addresses">
          {items.map((a, i) => (
            <Pressable key={a} accessibilityRole="button" onPress={() => { setPicked(a); onChange(a); setItems([]); }}
              style={({ pressed }) => [styles.row, i === items.length - 1 && styles.pressRuled, pressed && styles.pressed]}>
              <Text style={styles.rowText}>{a}</Text>
            </Pressable>
          ))}
        </View>
      )}
    </View>
  );
}

const useStyles = makeStyles(() => ({
  hint: { color: colors.textDim, fontSize: fs(12), lineHeight: 17, marginTop: -spacing(3), marginBottom: spacing(3) },
  list: { borderWidth: 1, borderColor: colors.line, borderRadius: radius.sm, backgroundColor: colors.white, marginTop: -spacing(3), marginBottom: spacing(4) },
  row: { paddingHorizontal: 12, paddingVertical: 12, minHeight: 44, borderBottomWidth: 1, borderBottomColor: colors.line, justifyContent: 'center' },
  rowText: { color: colors.text, fontSize: fs(15) },
  /* moved from inline styles (Styling R3) */
  spinnerTopBottom: { marginTop: -spacing(2), marginBottom: spacing(2) },
  pressRuled: { borderBottomWidth: 0 },
  pressed: { backgroundColor: colors.brandDim },
}));
