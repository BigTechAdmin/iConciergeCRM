import React, { useCallback, useState } from 'react';
import { Platform, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { colors, spacing, type, makeStyles, fs } from '../theme';
import { Banner, Button, Card, EmptyState, Field, Lede, Loading, SectionTitle } from '../components/ui';
import { Select } from '../components/inputs';
import { Screen } from '../components/Screen';
import { Ionicons } from '../components/icons';
import { portal } from '../api/portal';
import { useAuth } from '../auth/AuthContext';
import type { AppScreenProps } from '../navigation/types';

/* =============================================================================
 * CERTIFICATES AND MAPS (build 21b), reached from My Properties.
 *
 * Ordering a certificate (s603, s10.7, s735A, s121ZP, whichever the council
 * offers here) or a map or aerial photo extract for a property on the
 * resident's own account, paying the invoice, and downloading the certificate
 * once it is issued. A rates certificate can be issued as soon as it is paid;
 * the others are checked by an officer first. Only the resident's own orders.
 * ===========================================================================*/
const money = (n: any) => `$${Number(n || 0).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const STATUS: Record<string, string> = { awaiting_payment: 'Waiting for payment', ready: 'Paid, with the council', issued: 'Issued', sent: 'Sent', cancelled: 'Cancelled' };

export function PropertyInfoScreen({ navigation }: AppScreenProps<'PropertyInfo'>) {
  const styles = useStyles();
  const { isModuleOn } = useAuth();
  const [data, setData] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [ordering, setOrdering] = useState<'certificate' | 'map_extract' | null>(null);
  const [f, setF] = useState<Record<string, string | null>>({});
  const [busy, setBusy] = useState(false);
  const [opening, setOpening] = useState<string | null>(null);
  const load = useCallback(async () => { try { setError(null); setData(await portal.myCertificateOrders()); } catch (e: any) { setData({ properties: [], types: [], orders: [] }); setError(e?.message || 'Could not load your orders.'); } }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const set = (k: string, v: string | null) => setF((p) => ({ ...p, [k]: v }));

  const place = async () => {
    setBusy(true); setError(null);
    try {
      const r = await portal.orderCertificate({ kind: ordering, propertyId: f.propertyId, typeCode: f.typeCode, purpose: f.purpose || undefined, extractDetail: f.extractDetail || undefined });
      setDone(r.status === 'issued' ? `${r.orderNumber}: your certificate ${r.certificateNumber} is ready to download.`
        : r.status === 'awaiting_payment' ? `${r.orderNumber} is placed. Pay invoice ${r.invoiceNumber} (${money(r.fee)}) to send it to the council.`
          : `${r.orderNumber} is with the council.`);
      setOrdering(null); setF({}); load();
    } catch (e: any) { setError(e?.message || 'The order could not be placed.'); } finally { setBusy(false); }
  };
  const cancel = async (o: any) => { setError(null); try { await portal.cancelCertificateOrder(o.id); setDone(`${o.orderNumber} cancelled.`); load(); } catch (e: any) { setError(e?.message || 'It could not be cancelled.'); } };
  /* Opened with the resident's own session, never behind a link someone else could use. */
  const download = async (o: any) => {
    setOpening(o.id); setError(null);
    try {
      const { blob, fileName } = await portal.certificateDocument(o.id);
      if (Platform.OS === 'web') {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a'); a.href = url; a.target = '_blank'; a.rel = 'noopener'; a.download = fileName;
        document.body.appendChild(a); a.click();
        setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 60000);
      } else setDone('Open this certificate in the council’s website on this device to save it.');
    } catch (e: any) { setError(e?.message || 'We couldn’t open that certificate just now.'); } finally { setOpening(null); }
  };

  if (ordering) {
    const props = (data?.properties || []).map((p: any) => ({ value: p.id, label: p.address }));
    const types = (data?.types || []).map((t: any) => ({ value: t.typeCode, label: `${t.label} (${money(t.fee)})` }));
    const chosen = (data?.types || []).find((t: any) => t.typeCode === f.typeCode);
    return (
      <Screen title={ordering === 'certificate' ? 'Order a certificate' : 'Order a map extract'} onBack={() => setOrdering(null)} footerNote={<Banner kind="error">{error}</Banner>}
        footer={<View style={styles.row}><Button title="Cancel" variant="ghost" onPress={() => setOrdering(null)} style={styles.fill} /><Button title="Place order" busy={busy} onPress={place} style={styles.fill} /></View>}>
        <Lede>{ordering === 'certificate' ? 'Choose the property and the certificate. You pay the invoice in the app, and download the certificate here once it is issued.' : `Say what the extract should show. The fee is ${money(data?.mapExtract?.fee)}, and the council sends the extract once it is paid.`}</Lede>
        <Select label="Property" value={f.propertyId || null} options={props} onChange={(v) => set('propertyId', v)} placeholder="Choose the property" />
        {ordering === 'certificate' && <Select label="Certificate" value={f.typeCode || null} options={types} onChange={(v) => set('typeCode', v)} placeholder="Choose the certificate" />}
        {chosen && <Text style={styles.muted}>{chosen.issuedStraightAway ? 'Issued as soon as it is paid.' : 'Checked and issued by the council after it is paid.'}</Text>}
        {ordering === 'certificate'
          ? <Field label="What it is for (optional)" value={f.purpose || ''} onChangeText={(v) => set('purpose', v)} placeholder="For example, a sale or a refinance" />
          : <Field label="What the extract should show" multiline value={f.extractDetail || ''} onChangeText={(v) => set('extractDetail', v)} placeholder="For example, an aerial photo of the property, 2020, A4" />}
      </Screen>
    );
  }

  const orders = data?.orders || [];
  return (
    <Screen title="Certificates & maps" refreshing={false} onRefresh={load}>
      <Banner kind="success">{done}</Banner>
      <Banner kind="error">{error}</Banner>
      {data === null ? <Loading label="Loading…" /> : (<>
        {!data.properties.length ? <Lede>Add your property to your account first, from My Properties.</Lede> : (
          <View style={styles.row}>
            {data.types.length > 0 && <Button title="Order a certificate" onPress={() => { setDone(null); setOrdering('certificate'); }} style={styles.fill} />}
            {data.mapExtract && <Button title="Order a map extract" variant="ghost" onPress={() => { setDone(null); setOrdering('map_extract'); }} style={styles.fill} />}
          </View>
        )}
        {data.properties.length > 0 && !data.types.length && !data.mapExtract && <Lede>The council does not take these orders in the app yet.</Lede>}
        <SectionTitle>My orders</SectionTitle>
        {!orders.length && <EmptyState icon={<Ionicons name="document-text-outline" size={40} color={colors.brandLight} />} title="No orders yet" body="Certificates and map extracts you order show here." />}
        {orders.map((o: any) => (
          <Card key={o.id} style={styles.block}>
            <View style={styles.rowBetween}><Text style={styles.name}>{o.what}</Text><Text style={styles.status}>{STATUS[o.status] || o.status}</Text></View>
            <Text style={styles.body}>{o.address}</Text>
            <Text style={styles.muted}>{o.orderNumber}, {money(o.fee)}{o.invoiceNumber ? `, invoice ${o.invoiceNumber}` : ''}{o.certificateNumber ? `, certificate ${o.certificateNumber}` : ''}</Text>
            {o.statusNote && <Text style={styles.body}>{o.statusNote}</Text>}
            {o.canDownload && <Button title={opening === o.id ? 'Opening…' : 'Download the certificate'} onPress={() => download(o)} />}
            {o.status === 'awaiting_payment' && isModuleOn('invoices') && <Button title="Pay in My invoices" variant="ghost" onPress={() => navigation.navigate('MyInvoices')} />}
            {o.canCancel && <Button title="Cancel this order" variant="ghost" onPress={() => cancel(o)} />}
          </Card>
        ))}
      </>)}
    </Screen>
  );
}

const useStyles = makeStyles(() => ({
  block: { marginTop: spacing(3) },
  row: { flexDirection: 'row', gap: 10, flexWrap: 'wrap' },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  fill: { flex: 1 },
  name: { ...type.body, fontWeight: '700', color: colors.text, flexShrink: 1 },
  muted: { ...type.small, color: colors.textDim, marginTop: 4 },
  body: { ...type.body, color: colors.text, marginTop: 4 },
  status: { color: colors.brand, fontWeight: '700', fontSize: fs(12.5) },
}));
