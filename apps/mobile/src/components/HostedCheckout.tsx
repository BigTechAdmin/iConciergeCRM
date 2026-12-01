import React, { useEffect, useRef, useState } from 'react';
import { Linking, Modal, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { registerHostedCheckout, apiUrl } from '../api/client';
import { portal } from '../api/portal';
import { colors, makeStyles, fs, radius } from '../theme';

/* =============================================================================
 * THE BANK'S PAYMENT PAGE (BR-14)
 *
 * Mounted once beside the app. When a card payment answers that the card goes
 * on the bank's own page, the API client asks this to show it. On the web app
 * the page is a frame on the bank's own address, so the app cannot read the
 * card; in a native build it opens in the browser. When the bank's page is
 * finished, the page it returns to says "finished" and the payment carries on
 * where the resident left it. "I have finished" does the same where the
 * message cannot arrive.
 * ========================================================================== */
type Plan = { reference: string; pageUrl: string; chargeAmount?: number; notice?: string };

export function HostedCheckoutHost() {
  const styles = useStyles();
  const [cur, setCur] = useState<{ plan: Plan; resolve: (r: string) => void; reject: (e: Error) => void } | null>(null);
  const curRef = useRef(cur); curRef.current = cur;
  useEffect(() => {
    registerHostedCheckout((plan) => new Promise<string>((resolve, reject) => {
      setCur({ plan, resolve, reject });
      if (Platform.OS !== 'web') Linking.openURL(url(plan.pageUrl)).catch(() => undefined);
    }));
    if (Platform.OS !== 'web' || typeof window === 'undefined') return () => registerHostedCheckout(null);
    const onMsg = (e: MessageEvent) => {
      const c = curRef.current;
      if (c && e.data && e.data.lgerpPayment === 'finished' && e.data.reference === c.plan.reference) { setCur(null); c.resolve(c.plan.reference); }
    };
    window.addEventListener('message', onMsg);
    return () => { registerHostedCheckout(null); window.removeEventListener('message', onMsg); };
  }, []);
  if (!cur) return null;
  const amount = cur.plan.chargeAmount != null ? `$${cur.plan.chargeAmount.toFixed(2)}` : '';
  const finish = () => { const c = cur; setCur(null); c.resolve(c.plan.reference); };
  const close = () => { const c = cur; setCur(null); c.reject(new Error('The card payment was closed before it finished. If the bank said it was approved, do not pay again: it will appear on your account.')); };
  return (
    <Modal transparent animationType="fade" visible onRequestClose={close}>
      <View style={styles.backdrop}>
        <View style={styles.sheet} accessibilityViewIsModal>
          <Text style={styles.title} accessibilityRole="header" aria-level={2}>Card payment{amount ? `: ${amount}` : ''}</Text>
          <Text style={styles.note}>{cur.plan.notice || 'Your card is entered on the bank’s own page and is not sent to the council.'}</Text>
          {Platform.OS === 'web'
            ? React.createElement('iframe', { title: "The bank's payment page", src: url(cur.plan.pageUrl), style: { border: 0, width: '100%', height: 440, background: colors.white } })
            : <Text style={styles.note}>The bank's page has opened in your browser. Come back here when it says your payment is done.</Text>}
          <View style={styles.row}>
            <Pressable accessibilityRole="button" onPress={close} style={({ pressed }) => [styles.btn, styles.ghost, pressed && styles.pressedFade]}><Text style={styles.ghostText}>Close</Text></Pressable>
            <Pressable accessibilityRole="button" onPress={finish} style={({ pressed }) => [styles.btn, pressed && styles.pressedFade]}><Text style={styles.btnText}>I have finished</Text></Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

function url(u: string) { return /^https?:\/\//i.test(u) ? u : apiUrl(u); }

const useStyles = makeStyles(() => ({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', alignItems: 'center', justifyContent: 'center', padding: 12 },
  sheet: { backgroundColor: colors.white, borderRadius: radius.md, padding: 14, width: '100%', maxWidth: 520 },
  title: { fontSize: fs(17), fontWeight: '700', color: colors.text, marginBottom: 4 },
  note: { fontSize: fs(13), color: colors.subtle, marginBottom: 10 },
  row: { flexDirection: 'row', justifyContent: 'flex-end', marginTop: 10 },
  btn: { backgroundColor: colors.brand, borderRadius: radius.sm, paddingVertical: 10, paddingHorizontal: 14, marginLeft: 8 },
  btnText: { color: colors.white, fontWeight: '700' },
  ghost: { backgroundColor: colors.white, borderWidth: 1, borderColor: colors.border },
  ghostText: { color: colors.text, fontWeight: '600' },
  // Pressed look for the controls above (Styling R4).
  pressedFade: { opacity: 0.85 },
}));

/* Whether this council takes the card on the bank's own page. Read once per
   session; a pay screen then shows no card fields and sends `hosted: true`. */
let HOSTED: boolean | null = null;
let loading: Promise<boolean> | null = null;
export function useHostedCardEntry(): boolean {
  const [h, setH] = useState<boolean>(HOSTED === true);
  useEffect(() => {
    let on = true;
    if (HOSTED == null) {
      loading = loading || portal.cardEntry().then((r: any) => (HOSTED = !!r?.hosted)).catch(() => (HOSTED = false));
      loading.then((v) => { if (on) setH(v); });
    }
    return () => { on = false; };
  }, []);
  return h;
}
