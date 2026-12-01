import React, { useCallback, useState } from 'react';
import { Linking, Platform, Text, TextInput, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { colors, spacing, type, makeStyles, fs } from '../theme';
import { Banner, Button, Card, EmptyState, Lede, Loading, SectionTitle, PrivacyNote } from '../components/ui';
import { Screen } from '../components/Screen';
import { Ionicons } from '../components/icons';
import { SignaturePad, type SignatureValue } from '../components/SignaturePad';
import { portal } from '../api/portal';
import type { AppScreenProps } from '../navigation/types';

/* =============================================================================
 * DOCUMENTS TO SIGN (build 45, FRM-05).
 *
 * A hire agreement or any other document the council sends you for signature.
 * Read it, then sign with your finger or type your name. Only documents sent to
 * you are listed, and you see only your own part of who signs: another
 * resident's name is never shown. The signed copy is kept by the council and
 * can be opened here once everyone has signed.
 * ===========================================================================*/
const day = (v?: string | null) => (v ? new Date(String(v)).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const STATUS: Record<string, string> = { out: 'Out for signature', completed: 'Signed by everyone', declined: 'Declined', cancelled: 'Withdrawn by the council', expired: 'Expired' };

function openPdf(f: { filename: string; contentType: string; contentBase64: string }) {
  if (Platform.OS === 'web') {
    const bin = atob(f.contentBase64); const b = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i);
    const u = URL.createObjectURL(new Blob([b], { type: f.contentType }));
    window.open(u, '_blank'); setTimeout(() => URL.revokeObjectURL(u), 60000);
  } else Linking.openURL(`data:${f.contentType};base64,${f.contentBase64}`);
}

export function SigningScreen({ navigation }: AppScreenProps<'Signing'>) {
  const styles = useStyles();
  const [rows, setRows] = useState<any[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => { try { setError(null); setRows(await portal.signingList()); } catch (e: any) { setRows([]); setError(e?.message || 'Could not load your documents.'); } }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const waiting = (rows || []).filter((r) => r.myStatus === 'current' && r.status === 'out');
  const rest = (rows || []).filter((r) => !(r.myStatus === 'current' && r.status === 'out'));
  return (
    <Screen title="Documents to Sign" refreshing={false} onRefresh={load}>
      <Lede>Documents the council has sent you to sign, such as a hall hire agreement.</Lede>
      <Banner kind="error">{error}</Banner>
      {rows === null ? <Loading label="Loading…" /> : !rows.length
        ? <EmptyState icon={<Ionicons name="create-outline" size={40} color={colors.brandLight} />} title="Nothing to sign" body="When the council sends you a document to sign, it appears here and you are told." />
        : <>
          {waiting.length > 0 && <SectionTitle>Waiting for you</SectionTitle>}
          {waiting.map((r) => <Card key={r.id} style={styles.block}><Text style={styles.name}>{r.reference} {r.title}</Text><Text style={styles.muted}>You sign as {r.role}. Sent {day(r.createdAt)}.</Text><Button title="Read and sign" onPress={() => navigation.navigate('SignDocument', { id: r.id })} /></Card>)}
          {rest.length > 0 && <SectionTitle>Earlier</SectionTitle>}
          {rest.map((r) => <Card key={r.id} style={styles.block}><Text style={styles.name}>{r.reference} {r.title}</Text><Text style={styles.muted}>{STATUS[r.status] || r.status}{r.completedAt ? `, ${day(r.completedAt)}` : ''}. {r.myStatus === 'signed' ? 'You have signed.' : r.myStatus === 'waiting' ? 'Someone signs before you.' : ''}</Text><Button title="Open" variant="ghost" onPress={() => navigation.navigate('SignDocument', { id: r.id })} /></Card>)}
        </>}
    </Screen>
  );
}

export function SignDocumentScreen({ route, navigation }: AppScreenProps<'SignDocument'>) {
  const styles = useStyles();
  const id = route.params.id;
  const [d, setD] = useState<any | null>(null);
  const [sig, setSig] = useState<SignatureValue | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => { try { setError(null); setD(await portal.signingDetail(id)); } catch (e: any) { setError(e?.message || 'Could not open the document.'); } }, [id]);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const canSign = d && d.status === 'out' && d.myStatus === 'current' && d.provider === 'native';
  const sign = async () => {
    if (!sig) { setError('Draw your signature, or type your name.'); return; }
    if (!sig.agree) { setError('Tick to agree that this is your signature and that you agree to the document.'); return; }
    setBusy(true);
    try { const r = await portal.signDocument(id, sig); setDone(r?.completed ? 'Signed. Everyone has signed, and the council has the signed copy.' : 'Signed. Thank you. The council signs next.'); setError(null); load(); }
    catch (e: any) { setError(e?.message || 'The signature could not be saved.'); } finally { setBusy(false); }
  };
  return (
    <Screen title={d ? d.title : 'Document'} refreshing={false} onRefresh={load}>
      <Banner kind="error">{error}</Banner>
      <Banner kind="success">{done}</Banner>
      {!d ? (!error && <Loading label="Loading…" />) : <>
        <Card style={styles.block}>
          <Text style={styles.name}>{d.reference} {d.title}</Text>
          <Text style={styles.muted}>{STATUS[d.status] || d.status}{d.expiresOn ? `. Sign by ${day(d.expiresOn)}` : ''}.</Text>
          <Button title={d.status === 'completed' ? 'Open the signed copy' : 'Read the document'} variant="ghost" onPress={() => openPdf(d.document)} />
        </Card>
        <SectionTitle>Who signs, in order</SectionTitle>
        <Card style={styles.block}>
          {d.parties.map((p: any) => <Text key={p.id} style={styles.body}>{p.seq}. {p.role}{p.role === d.myRole ? ' (you)' : ''}: {p.status === 'signed' ? `signed ${day(p.signedAt)}` : p.status === 'current' ? 'to sign now' : p.status === 'declined' ? 'declined' : 'waiting'}</Text>)}
        </Card>
        {d.provider !== 'native' && d.status === 'out' && <Text style={styles.body}>This document is signed through the signing service the council uses. Follow the link in the email it sent you.</Text>}
        {canSign && !done && <>
          <SectionTitle>Your signature</SectionTitle>
          <SignaturePad value={sig} onChange={setSig} label={`Sign as ${d.myRole}`} />
          <PrivacyNote>The council keeps your signature with the document, when and from what device you signed, and a fingerprint of the document, so it can show the document has not changed since.</PrivacyNote>
          <Button title="Sign" onPress={sign} busy={busy} />
          <Button title="I do not want to sign" variant="ghost" onPress={() => navigation.navigate('DeclineDocument', { id, title: d.title })} />
        </>}
      </>}
    </Screen>
  );
}

export function DeclineDocumentScreen({ route, navigation }: AppScreenProps<'DeclineDocument'>) {
  const styles = useStyles();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const go = async () => {
    if (!reason.trim()) { setError('Say why you are not signing, so the council can help.'); return; }
    setBusy(true);
    try { await portal.declineDocument(route.params.id, reason.trim()); navigation.goBack(); }
    catch (e: any) { setError(e?.message || 'That could not be sent.'); } finally { setBusy(false); }
  };
  return (
    <Screen title="Decline to sign">
      <Lede>{route.params.title}</Lede>
      <Banner kind="error">{error}</Banner>
      <Text style={styles.body}>The council officer who sent it is told, with your reason.</Text>
      <TextInput style={styles.input} multiline value={reason} onChangeText={setReason} accessibilityLabel="Why you are not signing" placeholder="Why you are not signing" />
      <View style={styles.gap} />
      <Button title="Decline" variant="danger" onPress={go} busy={busy} />
    </Screen>
  );
}

const useStyles = makeStyles(() => ({
  block: { marginBottom: spacing(3) },
  name: { ...type.label, color: colors.text, fontSize: fs(16), marginBottom: spacing(1) },
  muted: { color: colors.textDim, fontSize: fs(13), marginBottom: spacing(2) },
  body: { color: colors.text, fontSize: fs(14), lineHeight: 20, marginBottom: spacing(1) },
  input: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white, borderRadius: 8, padding: 12, minHeight: 96, fontSize: fs(16), color: colors.text, textAlignVertical: 'top' },
  gap: { height: spacing(3) },
}));
