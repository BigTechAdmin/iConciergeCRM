import React, { useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { colors, radius, shadow, spacing, type, makeStyles, fs } from '../theme';
import { Banner, Button } from '../components/ui';
import { portal } from '../api/portal';
import { computeFieldStates, collectFields, ScreenNode } from './rules';
import { FIELD_REGISTRY, STATIC_REGISTRY, CONTAINER_TYPES } from './registry';
import { ScreenDef } from '../api/types';
import { signatureEmpty } from '../components/SignaturePad';

const newSession = () => 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => Math.floor(Math.random() * 16).toString(16));

/**
 * Renders a metadata screen definition. Walks the component tree via the
 * registries, evaluates conditional rules live for visibility/required, validates
 * on submit, and posts to the runtime (which re-validates authoritatively).
 * Unknown component types render a safe placeholder instead of crashing.
 */
export function DynamicForm({ def, onDone, initial, onValues, onSubmit, submitLabel }: {
  def: ScreenDef; onDone: () => void;
  /* Build 42: a caller that keeps the answers itself (a grant application saved
   * as a draft and picked up again on another device) passes the saved answers
   * in, is told of every change, and takes over what Submit does. Without these
   * the form behaves exactly as it always has. */
  initial?: Record<string, any>; onValues?: (v: Record<string, any>) => void;
  onSubmit?: (v: Record<string, any>) => Promise<void>; submitLabel?: string;
}) {
  const styles = useStyles();
  const [values, setValues] = useState<Record<string, any>>(() => ({ ...(initial || {}) }));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [banner, setBanner] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const states = useMemo(() => computeFieldStates(def.layout, def.rules || [], values), [def, values]);
  /* Build 45 (FRM-07): the council's own forms (not one a screen submits for
   * itself) report that they were opened, started, which field was reached and
   * that they were sent, never an answer, and can be saved to finish later. */
  const measured = !onSubmit;
  const session = useRef<string>(newSession());
  const touched = useRef<Set<string>>(new Set());
  const [draft, setDraft] = useState<{ data: Record<string, any>; updatedAt: string } | null>(null);
  const track = (events: Array<{ event: string; field?: string }>) => { if (measured) portal.formEvents(def.key, { sessionId: session.current, version: def.version, events: events.map((e) => ({ ...e, page: 0 })) }).catch(() => null); };
  useEffect(() => {
    if (!measured) return;
    track([{ event: 'view' }]);
    portal.formDraft(def.key).then((d) => { if (d && d.data && Object.keys(d.data).length) setDraft(d); }).catch(() => null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [def.key]);
  const setVal = (k: string, v: any) => {
    if (!touched.current.size) track([{ event: 'start' }]);
    if (!touched.current.has(k)) { touched.current.add(k); track([{ event: 'field', field: k }]); }
    setValues((s) => { const n = { ...s, [k]: v }; if (onValues) onValues(n); return n; });
  };
  const saveForLater = async () => {
    try { await portal.saveFormDraft(def.key, { data: values, sessionId: session.current }); setBanner({ kind: 'success', text: 'Saved. Open this form again to carry on. A signature is given when you send the form, so it is not kept in the draft.' }); }
    catch (e: any) { setBanner({ kind: 'error', text: e?.message || 'Could not save it for later.' }); }
  };

  const submit = async () => {
    setBanner(null);
    const errs: Record<string, string> = {};
    for (const f of collectFields(def.layout)) {
      const k = f.key as string;
      const st = states[k];
      if (!st?.visible) continue;
      const v = values[k];
      const empty = v === undefined || v === null || (typeof v === 'string' && v.trim() === '') || v === false || (f.type === 'signature' && signatureEmpty(v));
      if (st.required && empty) errs[k] = `${f.label || k} is required`;
    }
    setErrors(errs);
    if (Object.keys(errs).length) { setBanner({ kind: 'error', text: 'Please check the highlighted fields.' }); return; }
    setBusy(true);
    try {
      if (onSubmit) { await onSubmit(values); setBanner({ kind: 'success', text: 'Saved.' }); setTimeout(onDone, 300); return; }
      await portal.submitScreen(def.key, values, session.current);
      portal.clearFormDraft(def.key).catch(() => null);
      session.current = newSession(); touched.current = new Set(); setDraft(null);
      /* Clear the form beside the success banner.
       *
       * `onDone` takes the resident onwards, but it does not unmount this
       * component, so every answer stayed on the screen: "Submitted, thank you"
       * sat above a form still full of what had just been sent, with no
       * reference number anywhere to say the submission had landed. That reads
       * as "it did not go through", and the obvious response to it is to tap
       * Submit again, which lodges the whole thing a second time once the
       * idempotency window has passed. The errors go with the values, because a
       * highlighted field belongs to answers that are no longer there. */
      setValues({});
      setErrors({});
      setBanner({ kind: 'success', text: 'Submitted — thank you.' });
      setTimeout(onDone, 500);
    } catch (e: any) {
      setBanner({ kind: 'error', text: e?.message || 'Could not submit.' });
    } finally {
      setBusy(false);
    }
  };

  const renderNode = (node: ScreenNode, path: string): React.ReactNode => {
    if (!node || typeof node !== 'object' || !node.type) return null;
    // Containers
    if (CONTAINER_TYPES.includes(node.type)) {
      const kids = (node.children || []).map((c, i) => renderNode(c, `${path}.${i}`));
      if (node.type === 'screen') return <View key={path}>{kids}</View>;
      // section / card / row / column / grid / tabs → a titled card
      return (
        <View key={path} style={styles.card}>
          {!!node.title && <Text style={styles.sectionTitle}>{node.title}</Text>}
          {kids}
        </View>
      );
    }
    // Static
    const Static = STATIC_REGISTRY[node.type];
    if (Static) return <Static key={path} node={node} />;
    // Fields
    const Field = node.key ? FIELD_REGISTRY[node.type] : undefined;
    if (Field && node.key) {
      const st = states[node.key];
      if (!st?.visible) return null;
      return <Field key={path} node={node} value={values[node.key]} onChange={(v) => setVal(node.key as string, v)} state={st} error={errors[node.key]} />;
    }
    // Fail safe — never crash on unknown/invalid metadata.
    return <Text key={path} style={styles.unsupported}>⚠ Unsupported component: {node.type}</Text>;
  };

  return (
    <View>
      {/* Unconditional, so the region exists before the message does. Created at
          the same instant as its content, a live region announces nothing - and
          this is the renderer behind every form a council publishes, for both the
          confirmation and the failure. */}
      <Banner kind={banner?.kind || 'info'}>{banner?.text || ''}</Banner>
      {!!draft && <View style={styles.draft}>
        <Text style={styles.draftText}>You started this form on {new Date(draft.updatedAt).toLocaleDateString('en-AU')}.</Text>
        <Button title="Carry on" variant="ghost" onPress={() => { setValues({ ...draft.data }); setDraft(null); }} />
        <Button title="Start again" variant="ghost" onPress={() => { portal.clearFormDraft(def.key).catch(() => null); setDraft(null); }} />
      </View>}
      {renderNode(def.layout, 'root')}
      <Button title={submitLabel || 'Submit'} onPress={submit} busy={busy} style={styles.top4} />
      {measured && <Button title="Save for later" variant="ghost" onPress={saveForLater} style={styles.top2} />}
      <Text style={styles.ver}>{def.name} · v{def.version}</Text>
    </View>
  );
}

const useStyles = makeStyles(() => ({
  card: { backgroundColor: colors.card, borderRadius: radius.md, padding: spacing(4), marginBottom: spacing(3), ...shadow.card },
  sectionTitle: { ...type.label, color: colors.brand, textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: spacing(3) },
  unsupported: { color: colors.warn, fontSize: fs(12), backgroundColor: colors.warnBg, padding: 8, borderRadius: radius.sm, marginBottom: spacing(2) },
  ver: { color: colors.textDim, fontSize: fs(11), textAlign: 'center', marginTop: spacing(4) },
  /* moved from inline styles (Styling R3) */
  top4: { marginTop: spacing(4) },
  top2: { marginTop: spacing(2) },
  draft: { backgroundColor: colors.brandWash, borderRadius: radius.md, padding: spacing(3), marginBottom: spacing(3) },
  draftText: { color: colors.text, fontSize: fs(14), marginBottom: spacing(2) },
}));
