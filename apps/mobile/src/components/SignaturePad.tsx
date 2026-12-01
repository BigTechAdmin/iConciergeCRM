import React, { useMemo, useRef, useState } from 'react';
import { PanResponder, Pressable, Text, TextInput, View } from 'react-native';
import { colors, radius, spacing, makeStyles, fs } from '../theme';
import { CheckRow, FieldLabel } from './inputs';

/**
 * A signature, drawn with a finger or typed (build 45, FRM-05).
 *
 * Plain Views and PanResponder, so it needs no drawing library. What is sent is
 * the strokes in the pad's own units and the pad's size, or a typed name, with
 * the resident's agreement; the council's server draws the picture from the
 * strokes itself and records its hash.
 */
export type SignatureValue = { method: 'drawn' | 'typed'; strokes?: number[][][]; width?: number; height?: number; typedName?: string; agree: boolean };

const W = 320; const H = 120;

export function signatureEmpty(v: any): boolean {
  if (!v || typeof v !== 'object') return true;
  return v.method === 'typed' ? !String(v.typedName || '').trim() : !(v.strokes || []).length;
}

/** Points along each stroke, close enough together to read as a line. */
function dotsOf(strokes: number[][][]): number[][] {
  const out: number[][] = [];
  for (const st of strokes) {
    for (let i = 0; i < st.length; i++) {
      const [x, y] = st[i];
      if (i === 0) { out.push([x, y]); continue; }
      const [px, py] = st[i - 1];
      const n = Math.max(1, Math.ceil(Math.hypot(x - px, y - py) / 1.5));
      for (let k = 1; k <= n; k++) out.push([px + ((x - px) * k) / n, py + ((y - py) * k) / n]);
      if (out.length > 6000) return out;
    }
  }
  return out;
}

export function SignaturePad({ value, onChange, label = 'Your signature', error }: { value: SignatureValue | null; onChange: (v: SignatureValue | null) => void; label?: string; error?: string }) {
  const styles = useStyles();
  const [method, setMethod] = useState<'drawn' | 'typed'>(value?.method || 'drawn');
  const [strokes, setStrokes] = useState<number[][][]>(value?.strokes || []);
  const [typed, setTyped] = useState(value?.typedName || '');
  const [agree, setAgree] = useState(!!value?.agree);
  const box = useRef<{ w: number; h: number }>({ w: W, h: H });
  const live = useRef<number[][][]>(strokes);

  const emit = (m = method, s = live.current, t = typed, a = agree) => {
    if (m === 'typed') onChange(t.trim() ? { method: 'typed', typedName: t, agree: a } : null);
    else onChange(s.length ? { method: 'drawn', strokes: s, width: W, height: H, agree: a } : null);
  };
  const scale = (x: number, y: number) => [Math.round((x / box.current.w) * W * 10) / 10, Math.round((y / box.current.h) * H * 10) / 10];
  const pan = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderGrant: (e) => { live.current = [...live.current, [scale(e.nativeEvent.locationX, e.nativeEvent.locationY)]]; setStrokes(live.current); },
    onPanResponderMove: (e) => { const s = live.current.slice(); s[s.length - 1] = [...s[s.length - 1], scale(e.nativeEvent.locationX, e.nativeEvent.locationY)]; live.current = s; setStrokes(s); },
    onPanResponderRelease: () => emit('drawn', live.current),
    onPanResponderTerminate: () => emit('drawn', live.current),
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [agree]);
  const dots = useMemo(() => dotsOf(strokes), [strokes]);
  const clear = () => { live.current = []; setStrokes([]); emit('drawn', []); };

  return (
    <View style={styles.wrap}>
      <FieldLabel required>{label}</FieldLabel>
      <View style={styles.modes} accessibilityRole="radiogroup">
        {(['drawn', 'typed'] as const).map((m) => (
          <Pressable key={m} accessibilityRole="radio" aria-checked={method === m} accessibilityState={{ checked: method === m }} onPress={() => { setMethod(m); emit(m); }} style={[styles.mode, method === m && styles.modeOn]}>
            <Text style={[styles.modeText, method === m && styles.modeTextOn]}>{m === 'drawn' ? 'Draw' : 'Type my name'}</Text>
          </Pressable>
        ))}
      </View>
      {method === 'drawn' ? (
        <>
          <View style={[styles.pad, !!error && styles.padErr]} accessibilityLabel="Signature pad. Sign with your finger." {...pan.panHandlers}
            onLayout={(e) => { box.current = { w: e.nativeEvent.layout.width || W, h: e.nativeEvent.layout.height || H }; }}>
            {dots.map((d, i) => <View key={i} pointerEvents="none" style={[styles.dot, { left: `${(d[0] / W) * 100}%`, top: `${(d[1] / H) * 100}%` }]} />)}
            {!dots.length && <Text style={styles.hint} pointerEvents="none">Sign here</Text>}
          </View>
          <Pressable onPress={clear} accessibilityRole="button" style={styles.clear}><Text style={styles.clearText}>Clear</Text></Pressable>
        </>
      ) : (
        <>
          <TextInput style={styles.input} value={typed} placeholder="Your full name" accessibilityLabel="Your full name" onChangeText={(t) => { setTyped(t); emit('typed', live.current, t); }} />
          {!!typed.trim() && <Text style={styles.typed}>{typed}</Text>}
        </>
      )}
      <CheckRow label="I agree that this is my signature and that I agree to the document." value={agree} onChange={(a) => { setAgree(a); emit(method, live.current, typed, a); }} />
      {!!error && <Text style={styles.err}>{error}</Text>}
    </View>
  );
}

const useStyles = makeStyles(() => ({
  wrap: { marginBottom: spacing(3) },
  modes: { flexDirection: 'row', gap: spacing(2), marginBottom: spacing(2) },
  mode: { borderWidth: 1, borderColor: colors.line, borderRadius: radius.sm, paddingVertical: 8, paddingHorizontal: 12, backgroundColor: colors.white },
  modeOn: { borderColor: colors.brand, backgroundColor: colors.brandWash },
  modeText: { color: colors.text, fontSize: fs(14) },
  modeTextOn: { color: colors.brand, fontWeight: '600' },
  pad: { width: '100%', aspectRatio: W / H, borderWidth: 1, borderStyle: 'dashed', borderColor: colors.line, borderRadius: radius.sm, backgroundColor: colors.white, overflow: 'hidden', position: 'relative' },
  padErr: { borderColor: colors.danger },
  dot: { position: 'absolute', width: 3, height: 3, marginLeft: -1.5, marginTop: -1.5, borderRadius: 1.5, backgroundColor: colors.text },
  hint: { position: 'absolute', left: 12, bottom: 8, color: colors.textDim, fontSize: fs(12) },
  clear: { alignSelf: 'flex-end', paddingVertical: 6, paddingHorizontal: 4 },
  clearText: { color: colors.brand, fontWeight: '600', fontSize: fs(14) },
  input: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white, borderRadius: radius.sm, paddingHorizontal: 14, paddingVertical: 13, fontSize: fs(16), color: colors.text },
  typed: { fontSize: fs(26), fontStyle: 'italic', color: colors.text, paddingVertical: spacing(2) },
  err: { color: colors.danger, fontSize: fs(12), marginTop: 4 },
}));
