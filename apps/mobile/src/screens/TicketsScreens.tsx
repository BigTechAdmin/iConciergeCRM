import React, { useCallback, useEffect, useState } from 'react';
import { Image, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, spacing, type, makeStyles, fs } from '../theme';
import { Banner, Button, Card, Field, Lede, Loading, SectionTitle } from '../components/ui';
import { CheckRow } from '../components/inputs';
import { Screen } from '../components/Screen';
import { useHostedCardEntry } from '../components/HostedCheckout';
import { portal } from '../api/portal';
import type { AppScreenProps } from '../navigation/types';

/* =============================================================================
 * EVENT TICKETS IN THE RESIDENT APP (BR-T1 to BR-T9)
 *
 * What is on sale, buying tickets (or seats) and paying by card, and the
 * resident's own tickets with their QR codes, wallet passes and returns.
 * Everything here is the signed-in resident's own: the server scopes every
 * order, ticket and credit to their customer record.
 * ========================================================================== */
const money = (n: any) => `$${Number(n || 0).toFixed(2)}`;
const when = (v?: string | null) => (v ? new Date(v).toLocaleString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '');

export function TicketEventsScreen({ navigation }: AppScreenProps<'TicketEvents'>) {
  const styles = useStyles();
  const [events, setEvents] = useState<any[] | null>(null);
  const [seasons, setSeasons] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    portal.ticketEvents().then(setEvents).catch((e: any) => { setError(e?.message || 'Could not load the events.'); setEvents([]); });
    portal.ticketSeasons().then(setSeasons).catch(() => setSeasons([]));
  }, []);
  const buyBundle = async (id: string) => {
    setBusy(id); setError(null);
    try { await portal.createTicketOrder({ seasonId: id }); navigation.navigate('MyTickets'); }
    catch (e: any) { setError(e?.message || 'That could not be held.'); }
    finally { setBusy(null); }
  };
  return (
    <Screen title="Event Tickets">
      <Lede>Events the council is selling tickets for. Choose one to see the prices and buy.</Lede>
      <Banner kind="error">{error}</Banner>
      {events === null ? <Loading label="Loading the events…" /> : events.map((e) => (
        <Pressable key={e.id} accessibilityRole="button" accessibilityLabel={`${e.title}, ${when(e.startsAt)}`} onPress={() => navigation.navigate('TicketEvent', { id: e.id })}>
          <Card style={styles.card}>
            <Text style={styles.title}>{e.title}</Text>
            <Text style={styles.muted}>{when(e.startsAt)}{e.venue ? `, ${e.venue}` : ''}{e.seated ? ', seated' : ''}</Text>
            {!!e.description && <Text style={styles.body} numberOfLines={3}>{e.description}</Text>}
          </Card>
        </Pressable>
      ))}
      {events !== null && !events.length && <Text style={styles.muted}>No events are on sale right now.</Text>}
      {seasons.length > 0 && <>
        <SectionTitle>Seasons and bundles</SectionTitle>
        {seasons.map((s) => (
          <Card key={s.id} style={styles.card}>
            <Text style={styles.title}>{s.name}</Text>
            <Text style={styles.muted}>{s.kind === 'bundle' ? 'A ticket to each event in the bundle' : `A pass for any ${s.maxEvents} events in the season`}, {money(s.price)}</Text>
            {!!s.description && <Text style={styles.body}>{s.description}</Text>}
            <Button title={`Buy for ${money(s.price)}`} variant="ghost" busy={busy === s.id} onPress={() => buyBundle(s.id)} />
          </Card>
        ))}
      </>}
      <Button title="My tickets" variant="ghost" onPress={() => navigation.navigate('MyTickets')} />
    </Screen>
  );
}

function CardForm({ onPay, busy, total }: { onPay: (b: any) => void; busy: boolean; total: number }) {
  const styles = useStyles();
  const hosted = useHostedCardEntry();
  const [c, setC] = useState({ number: '', mm: '', yy: '', cvv: '', holder: '' });
  const [err, setErr] = useState<string | null>(null);
  const go = () => {
    setErr(null);
    if (hosted) { onPay({ hosted: true }); return; }
    const digits = c.number.replace(/\D/g, '');
    if (digits.length < 12) { setErr('Enter a valid card number.'); return; }
    if (!(Number(c.mm) >= 1 && Number(c.mm) <= 12) || !/^\d{2}$/.test(c.yy.trim())) { setErr('Enter the expiry as MM and YY.'); return; }
    if (!/^\d{3,4}$/.test(c.cvv.trim())) { setErr('Enter the 3 or 4 digit security number.'); return; }
    onPay({ cardNumber: digits, cvn: c.cvv.trim(), expiryMonth: c.mm.trim(), expiryYear: c.yy.trim(), cardHolder: c.holder.trim() || undefined });
  };
  return (
    <View>
      <Banner kind="error">{err}</Banner>
      {!hosted && <>
        <Field label="Name on the card" value={c.holder} onChangeText={(v) => setC({ ...c, holder: v })} />
        <Field label="Card number" value={c.number} onChangeText={(v) => setC({ ...c, number: v })} keyboardType="number-pad" autoComplete="cc-number" />
        <View style={styles.pair}>
          <View style={styles.fill}><Field label="Expiry MM" value={c.mm} onChangeText={(v) => setC({ ...c, mm: v })} keyboardType="number-pad" /></View>
          <View style={styles.fill}><Field label="Expiry YY" value={c.yy} onChangeText={(v) => setC({ ...c, yy: v })} keyboardType="number-pad" /></View>
          <View style={styles.fill}><Field label="CVN" value={c.cvv} onChangeText={(v) => setC({ ...c, cvv: v })} keyboardType="number-pad" secureTextEntry /></View>
        </View>
      </>}
      <Button title={`Pay ${money(total)}`} busy={busy} onPress={go} />
    </View>
  );
}

export function TicketEventScreen({ navigation, route }: AppScreenProps<'TicketEvent'>) {
  const styles = useStyles();
  const { id } = route.params;
  const [ev, setEv] = useState<any | null>(null);
  const [qty, setQty] = useState<Record<string, number>>({});
  const [seats, setSeats] = useState<string[]>([]);
  const [seatType, setSeatType] = useState<string | null>(null);
  const [order, setOrder] = useState<any | null>(null);
  const [credits, setCredits] = useState<any[]>([]);
  const [useCredit, setUseCredit] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    portal.ticketEvent(id).then((e) => { setEv(e); setSeatType(e.types[0]?.id || null); }).catch((e: any) => setError(e?.message || 'Could not load the event.'));
    portal.ticketCredits().then((c) => setCredits(c.filter((x) => x.remaining > 0))).catch(() => setCredits([]));
  }, [id]);
  const step = (t: string, d: number) => setQty((q) => ({ ...q, [t]: Math.max(0, (q[t] || 0) + d) }));
  const hold = async () => {
    setError(null); setBusy(true);
    try {
      const items = ev.seats ? [{ ticketTypeId: seatType!, seatIds: seats }] : Object.entries(qty).filter(([, n]) => n > 0).map(([k, n]) => ({ ticketTypeId: k, quantity: n }));
      if (!items.length || (ev.seats && !seats.length)) { setError(ev.seats ? 'Choose your seats.' : 'Choose how many tickets.'); return; }
      setOrder(await portal.createTicketOrder({ eventId: id, items }));
    } catch (e: any) { setError(e?.message || 'The tickets could not be held.'); }
    finally { setBusy(false); }
  };
  const pay = async (card: any) => {
    setError(null); setBusy(true);
    try {
      const r = await portal.payTicketOrder(order.id, { ...card, creditIds: useCredit ? credits.map((c) => c.id) : undefined });
      setOrder(r);
    } catch (e: any) { setError(e?.message || 'The payment did not go through.'); }
    finally { setBusy(false); }
  };
  if (!ev) return <Screen title="Tickets"><Banner kind="error">{error}</Banner>{!error && <Loading label="Loading…" />}</Screen>;
  if (order?.status === 'paid') {
    return (
      <Screen title="Your tickets">
        <Banner kind="success">{`Paid. ${order.tickets.length} ticket(s) for ${ev.title}. Show the QR code at the door, on your phone or printed.`}</Banner>
        <Button title="See my tickets" onPress={() => navigation.navigate('MyTickets')} />
      </Screen>
    );
  }
  const creditTotal = credits.reduce((t, c) => t + Number(c.remaining), 0);
  return (
    <Screen title={ev.title}>
      <Text style={styles.muted}>{when(ev.startsAt)}{ev.venue ? `, ${ev.venue}` : ''}</Text>
      {!!ev.description && <Text style={styles.body}>{ev.description}</Text>}
      {ev.refundPolicy && <Text style={styles.small}>{`Refunds: ${ev.refundPolicy.rules.map((r: any) => `${r.refundPct}% from ${r.daysBefore} days before`).join('; ')}${ev.refundPolicy.adminFee ? `, less a ${money(ev.refundPolicy.adminFee)} fee` : ''}${ev.refundPolicy.allowCredit ? '. A credit can be taken instead.' : '.'}`}</Text>}
      <Banner kind="error">{error}</Banner>
      {!order && <>
        {ev.seats ? <>
          <SectionTitle>Choose your seats</SectionTitle>
          {ev.types.length > 1 && <View style={styles.typeRow}>{ev.types.map((t: any) => <Button key={t.id} title={`${t.name} ${money(t.priceNow)}`} variant={seatType === t.id ? 'primary' : 'ghost'} accessibilityLabel={`${t.name} ${money(t.priceNow)}${seatType === t.id ? ', chosen' : ''}`} onPress={() => setSeatType(t.id)} />)}</View>}
          {/* BR-25: a wide hall does not fit a phone. The map scrolls sideways
              inside its own box, so every seat can be reached and the page
              itself never scrolls sideways. */}
          <Text style={styles.small}>Swipe the seat map sideways to see the whole hall.</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator accessibilityLabel="Seat map" contentContainerStyle={styles.seatMap}>
          <View>
          <Text style={styles.stage}>Stage</Text>
          {Array.from(new Set(ev.seats.map((s: any) => `${s.section}|${s.row}`))).map((rk: any) => { const [section, row] = rk.split('|'); return (
            <View key={rk} style={styles.seatRow}>
              <Text style={styles.rowLabel}>{row}</Text>
              {ev.seats.filter((s: any) => s.section === section && s.row === row).map((s: any) => { const on = seats.includes(s.id); return (
                <Pressable key={s.id} disabled={!s.available} accessibilityRole="button" accessibilityState={{ selected: on, disabled: !s.available }} aria-pressed={on} aria-disabled={!s.available} accessibilityLabel={`${section} row ${row} seat ${s.number}${s.kind !== 'standard' ? `, ${s.kind}` : ''}${s.available ? '' : ', taken'}`}
                  onPress={() => setSeats(on ? seats.filter((x) => x !== s.id) : [...seats, s.id])}
                  style={[styles.seat, !s.available && styles.seatTaken, s.kind === 'accessible' && styles.seatAccessible, on && styles.seatOn]}>
                  <Text style={[styles.seatText, on && styles.onBrand]}>{s.number}</Text>
                </Pressable>); })}
            </View>); })}
          </View>
          </ScrollView>
          <Text style={styles.small}>{`${seats.length} seat(s) chosen. Blue seats are accessible.`}</Text>
        </> : <>
          <SectionTitle>Tickets</SectionTitle>
          {ev.types.map((t: any) => (
            <Card key={t.id} style={styles.typeCard}>
              <View style={styles.fill}>
                <Text style={styles.strong}>{t.name}{t.admits > 1 ? ` (admits ${t.admits})` : ''}</Text>
                <Text style={styles.muted}>{money(t.priceNow)}{t.priceLabel ? ` ${t.priceLabel}` : ''}{t.priceLabel && t.priceNow < t.price ? `, then ${money(t.price)}` : ''}{t.needsConcession ? '. Bring your concession card.' : ''}{t.remaining != null && t.remaining < 20 ? `. ${t.remaining} left.` : ''}</Text>
              </View>
              <View style={styles.stepper}>
                <Button title="−" variant="ghost" accessibilityLabel={`One fewer ${t.name}`} onPress={() => step(t.id, -1)} />
                <Text style={styles.qty} accessibilityLabel={`${qty[t.id] || 0} ${t.name}`}>{qty[t.id] || 0}</Text>
                <Button title="+" variant="ghost" accessibilityLabel={`One more ${t.name}`} onPress={() => step(t.id, 1)} />
              </View>
            </Card>
          ))}
        </>}
        <Button title="Hold these tickets" busy={busy} onPress={hold} />
      </>}
      {order && order.status === 'held' && <Card>
        <Text style={styles.strong}>{`Held for you until ${new Date(order.holdExpiresAt).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' })}`}</Text>
        {order.tickets.map((t: any) => <Text key={t.id} style={styles.body}>{`${t.type}${t.seat ? `, ${t.seat}` : ''}: ${money(t.price)}`}</Text>)}
        <Text style={styles.strong}>{`Total ${money(order.total)}`}</Text>
        {creditTotal > 0 && <CheckRow label={`Use my ticket credit (${money(creditTotal)})`} value={useCredit} onChange={setUseCredit} />}
        <CardForm busy={busy} total={Math.max(0, order.total - (useCredit ? creditTotal : 0))} onPay={pay} />
        <Button title="Cancel and let them go" variant="ghost" onPress={() => portal.cancelTicketOrder(order.id).then(() => setOrder(null)).catch(() => setOrder(null))} />
      </Card>}
    </Screen>
  );
}

export function MyTicketsScreen(_: AppScreenProps<'MyTickets'>) {
  const styles = useStyles();
  const [orders, setOrders] = useState<any[] | null>(null);
  const [open, setOpen] = useState<any | null>(null);
  const [credits, setCredits] = useState<any[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [quote, setQuote] = useState<{ ticketId: string; q: any } | null>(null);
  const load = useCallback(() => {
    portal.ticketOrders().then(setOrders).catch((e: any) => { setError(e?.message || 'Could not load your tickets.'); setOrders([]); });
    portal.ticketCredits().then(setCredits).catch(() => setCredits([]));
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const show = (id: string) => portal.ticketOrder(id).then(setOpen).catch((e: any) => setError(e?.message || 'Could not open the order.'));
  const apple = async (ticketId: string) => {
    try {
      const r = await portal.appleWalletPass(ticketId);
      if (Platform.OS === 'web') {
        const bin = atob(r.contentBase64); const b = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i);
        const u = URL.createObjectURL(new Blob([b], { type: r.contentType })); const a = document.createElement('a'); a.href = u; a.download = r.fileName; a.click(); setTimeout(() => URL.revokeObjectURL(u), 30000);
      } else { await Linking.openURL(`data:${r.contentType};base64,${r.contentBase64}`); }
    } catch (e: any) { setError(e?.message || 'The pass could not be made.'); }
  };
  const google = async (ticketId: string) => { try { const r = await portal.googleWalletLink(ticketId); await Linking.openURL(r.url); } catch (e: any) { setError(e?.message || 'The Google Wallet link could not be made.'); } };
  const ask = async (ticketId: string) => { setError(null); try { setQuote({ ticketId, q: await portal.ticketRefundQuote([ticketId]) }); } catch (e: any) { setError(e?.message || 'That ticket cannot be returned.'); } };
  const doReturn = async (mode: 'refund' | 'credit') => {
    if (!quote) return;
    try { const r = await portal.returnTickets([quote.ticketId], mode); setMsg(mode === 'refund' ? `${money(r.amount)} is on its way back to your card.` : `${money(r.amount)} credit is on your account for your next tickets.`); setQuote(null); if (open) show(open.id); load(); }
    catch (e: any) { setError(e?.message || 'That ticket could not be returned.'); }
  };
  return (
    <Screen title="My Tickets">
      <Banner kind="error">{error}</Banner>
      <Banner kind="success">{msg}</Banner>
      {credits.some((c) => c.remaining > 0) && <Text style={styles.body}>{`Ticket credit: ${money(credits.reduce((t, c) => t + Number(c.remaining), 0))}, used when you next buy.`}</Text>}
      {open ? <>
        <SectionTitle>{`${open.orderNumber}: ${open.event}`}</SectionTitle>
        {open.passes?.map((p: any) => <Text key={p.id} style={styles.body}>{`${p.name}: ${p.kind === 'season' ? `${p.eventsUsed} of ${p.maxEvents} events used` : 'bundle'}`}</Text>)}
        {open.tickets.map((t: any) => (
          <Card key={t.id} style={styles.card}>
            <Text style={styles.strong}>{`${t.event}, ${when(t.startsAt)}`}</Text>
            <Text style={styles.muted}>{`${t.type}${t.seat ? `, ${t.seat}` : ''} · ${t.ticketNumber} · ${t.status === 'checked_in' ? 'used' : t.status}`}</Text>
            {t.qr && <Image source={{ uri: t.qr }} style={styles.qr} accessibilityLabel={`QR code for ticket ${t.ticketNumber}`} />}
            {t.status === 'valid' && <View style={styles.typeRow}>
              <Button title="Add to Apple Wallet" variant="ghost" onPress={() => apple(t.id)} />
              <Button title="Add to Google Wallet" variant="ghost" onPress={() => google(t.id)} />
              <Button title="Return this ticket" variant="ghost" onPress={() => ask(t.id)} />
            </View>}
            {quote && quote.ticketId === t.id && <View>
              <Text style={styles.body}>{`${quote.q.daysBefore} days before the event, the council gives back ${quote.q.pct}%: ${money(quote.q.refund)} to your card${quote.q.adminFee ? ` after a ${money(quote.q.adminFee)} fee` : ''}${quote.q.allowCredit ? `, or ${money(quote.q.credit)} as credit` : ''}.`}</Text>
              {quote.q.refund > 0 && <Button title={`Refund ${money(quote.q.refund)}`} onPress={() => doReturn('refund')} />}
              {quote.q.allowCredit && quote.q.credit > 0 && <Button title={`Take ${money(quote.q.credit)} credit`} variant="ghost" onPress={() => doReturn('credit')} />}
            </View>}
          </Card>
        ))}
        <Button title="All my orders" variant="ghost" onPress={() => setOpen(null)} />
      </> : orders === null ? <Loading label="Loading your tickets…" /> : <>
        {orders.map((o) => (
          <Pressable key={o.id} accessibilityRole="button" accessibilityLabel={`${o.event}, ${o.tickets} tickets, ${o.status}`} onPress={() => show(o.id)}>
            <Card style={styles.card}>
              <Text style={styles.strong}>{o.event}</Text>
              <Text style={styles.muted}>{`${o.orderNumber} · ${o.tickets} ticket(s) · ${money(o.total)} · ${o.status === 'held' ? 'not paid yet' : o.status}`}</Text>
            </Card>
          </Pressable>
        ))}
        {!orders.length && <Text style={styles.muted}>You have no tickets yet.</Text>}
      </>}
    </Screen>
  );
}

const useStyles = makeStyles(() => ({
  card: { marginTop: spacing(3) },
  title: { ...type.body, fontWeight: '700', color: colors.text, fontSize: fs(17) },
  strong: { ...type.body, fontWeight: '700', color: colors.text },
  body: { ...type.body, color: colors.text, marginTop: spacing(1) },
  muted: { ...type.small, color: colors.textDim, marginTop: spacing(1) },
  small: { ...type.small, color: colors.textDim, marginVertical: spacing(2) },
  pair: { flexDirection: 'row', gap: spacing(2) },
  typeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing(2), marginTop: spacing(2) },
  typeCard: { marginTop: spacing(2), flexDirection: 'row', alignItems: 'center' },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: spacing(1) },
  qty: { ...type.body, fontWeight: '700', minWidth: 24, textAlign: 'center', color: colors.text },
  stage: { ...type.small, textAlign: 'center', color: colors.textDim, marginVertical: spacing(2) },
  seatMap: { paddingHorizontal: spacing(2), minWidth: '100%', justifyContent: 'center' },
  seatRow: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 4, marginBottom: 4 },
  rowLabel: { width: 22, ...type.small, color: colors.textDim },
  seat: { width: 30, height: 30, borderRadius: radius.sm, borderWidth: 1, borderColor: colors.line, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.card },
  seatTaken: { backgroundColor: colors.line, opacity: 0.5 },
  seatAccessible: { backgroundColor: colors.ticketBg },
  seatOn: { backgroundColor: colors.brand, borderColor: colors.brand },
  seatText: { fontSize: fs(11), color: colors.text },
  qr: { width: 220, height: 220, alignSelf: 'center', marginTop: spacing(2) },
  /* moved from inline styles (Styling R3) */
  fill: { flex: 1 },
  onBrand: { color: colors.onBrand },
}));
