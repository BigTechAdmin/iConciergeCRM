import React, { useCallback, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { colors, spacing, type, makeStyles, fs } from '../theme';
import { Banner, Button, Card, EmptyState, Field, Lede, Loading, SectionTitle } from '../components/ui';
import { DateField } from '../components/Calendar';
import { Screen } from '../components/Screen';
import { Select, CheckRow, FieldLabel } from '../components/inputs';
import { Ionicons } from '../components/icons';
import { portal } from '../api/portal';
import { pickDocument } from '../util/image';
import { DynamicForm } from '../lowcode/DynamicForm';
import type { AppScreenProps } from '../navigation/types';

/* =============================================================================
 * COMMUNITY GRANTS (build 42).
 *
 * A community group applies for a council grant. The group is an organisation
 * with members: the person who adds it manages it and can invite others by the
 * email they sign in with, so several people can work on one application from
 * any device. A draft is saved as they go. Before starting, the app checks the
 * round's rules and says plainly why an organisation cannot apply. After the
 * decision, the group accepts the funding agreement and sends its progress
 * reports and acquittal here. Nothing here shows another organisation's
 * applications, and members see the organisation, not each other's details.
 * ===========================================================================*/
const money = (n: any) => `$${Number(n || 0).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const day = (v?: string | null) => (v ? new Date(String(v).length <= 10 ? `${v}T00:00:00` : String(v)).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' }) : '');

type Mode = { kind: 'home' } | { kind: 'org'; org?: any } | { kind: 'start'; round: any } | { kind: 'app'; id: string } | { kind: 'report'; app: any; acquittal: boolean };

export function CommunityGrantsScreen(_props: AppScreenProps<'CommunityGrants'>) {
  const styles = useStyles();
  const [home, setHome] = useState<any | null>(null);
  const [mode, setMode] = useState<Mode>({ kind: 'home' });
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const load = useCallback(async () => { try { setError(null); setHome(await portal.grantsHome()); } catch (e: any) { setHome({ organisations: [], invitations: [], rounds: [], applications: [] }); setError(e?.message || 'Could not load community grants.'); } }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const back = (msg?: string) => { setDone(msg || null); setMode({ kind: 'home' }); load(); };

  if (mode.kind === 'org') return <OrgForm org={mode.org} orgTypes={home?.orgTypes || []} onDone={back} />;
  if (mode.kind === 'start') return <StartForm round={mode.round} organisations={home?.organisations || []} onBack={() => setMode({ kind: 'home' })} onStarted={(id) => setMode({ kind: 'app', id })} />;
  if (mode.kind === 'app') return <ApplicationView id={mode.id} home={home} onBack={back} onReport={(app, acquittal) => setMode({ kind: 'report', app, acquittal })} />;
  if (mode.kind === 'report') return <ReportForm app={mode.app} acquittal={mode.acquittal} onBack={() => setMode({ kind: 'app', id: mode.app.id })} onDone={(m) => { setDone(m); setMode({ kind: 'app', id: mode.app.id }); }} />;

  const accept = async (inv: any) => { setError(null); try { await portal.grantAcceptInvitation(inv.id); setDone(`You are now a member of ${inv.organisation}.`); load(); } catch (e: any) { setError(e?.message || 'The invitation could not be accepted.'); } };
  const orgs = home?.organisations || [];
  return (
    <Screen title="Community grants" refreshing={false} onRefresh={load}>
      <Lede>Apply for a council grant for your community group. Add your organisation first; you can invite other members to help with an application.</Lede>
      <Banner kind="success">{done}</Banner>
      <Banner kind="error">{error}</Banner>
      {home === null ? <Loading label="Loading…" /> : <>
        {(home.invitations || []).map((inv: any) => (
          <Card key={inv.id} style={styles.block}><Text style={styles.body}>You have been invited to join {inv.organisation}.</Text><Button title="Join" onPress={() => accept(inv)} /></Card>
        ))}
        <SectionTitle>Your organisations</SectionTitle>
        {!orgs.length && <Text style={styles.muted}>You have not added an organisation yet.</Text>}
        {orgs.map((o: any) => (
          <Card key={o.id} style={styles.block}>
            <Text style={styles.name}>{o.name}</Text>
            <Text style={styles.muted}>{String(o.orgType || '').replace('_', ' ').replace(/^./, (ch) => ch.toUpperCase())}{o.abn ? `, ABN ${o.abn}` : ''}{o.role === 'owner' ? ', you manage it' : ''}</Text>
            {o.role === 'owner' && <Button title="Details and members" variant="ghost" onPress={() => { setDone(null); setMode({ kind: 'org', org: o }); }} />}
          </Card>
        ))}
        <Button title="Add an organisation" variant="ghost" onPress={() => { setDone(null); setMode({ kind: 'org' }); }} />

        <SectionTitle>Your applications</SectionTitle>
        {!(home.applications || []).length && <Text style={styles.muted}>No applications yet.</Text>}
        {(home.applications || []).map((a: any) => (
          <Card key={a.id} style={styles.block}>
            <Text style={styles.name}>{a.projectTitle}</Text>
            <Text style={styles.body}>{a.reference}, {a.organisation}. {a.awardId ? `Awarded ${money(a.awardAmount)}` : a.statusLabel}</Text>
            <Text style={styles.muted}>{a.round}{a.status === 'draft' ? `, closes ${day(a.closesAt)}` : ''}</Text>
            <Button title={a.status === 'draft' ? 'Carry on' : 'Open'} variant="ghost" onPress={() => { setDone(null); setMode({ kind: 'app', id: a.id }); }} />
          </Card>
        ))}

        <SectionTitle>Open grant rounds</SectionTitle>
        {!(home.rounds || []).length ? (
          <EmptyState icon={<Ionicons name="cash-outline" size={40} color={colors.brandLight} />} title="No grant round is open" body="When the council opens a round for applications, it appears here." />
        ) : (home.rounds || []).map((r: any) => (
          <Card key={r.id} style={styles.block}>
            <Text style={styles.name}>{r.name}</Text>
            <Text style={styles.muted}>{r.program}. {r.status === 'open' ? `Closes ${day(r.closesAt)}` : `Opens ${day(r.opensAt)}`}</Text>
            {!!r.description && <Text style={styles.body}>{r.description}</Text>}
            {(r.minRequest || r.maxRequest) ? <Text style={styles.body}>Requests from {money(r.minRequest)} to {money(r.maxRequest)}.</Text> : null}
            {!!(r.requiredDocuments || []).length && <Text style={styles.muted}>You will need: {r.requiredDocuments.map((d: any) => d.label.toLowerCase()).join(', ')}.</Text>}
            {r.status === 'open' && <Button title={orgs.length ? 'Check and apply' : 'Add an organisation to apply'} variant="ghost" onPress={() => { setDone(null); setMode(orgs.length ? { kind: 'start', round: r } : { kind: 'org' }); }} />}
          </Card>
        ))}
      </>}
    </Screen>
  );
}

function OrgForm({ org, orgTypes, onDone }: { org?: any; orgTypes: string[]; onDone: (m?: string) => void }) {
  const styles = useStyles();
  const [d, setD] = useState<any>({ name: org?.name || '', orgType: org?.orgType || 'community', abn: org?.abn || '', incorporationNumber: org?.incorporationNumber || '', email: org?.email || '', phone: org?.phone || '', suburb: org?.suburb || '', postcode: org?.postcode || '', inLga: org?.inLga ?? true });
  const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null); const [note, setNote] = useState<string | null>(null);
  const [invite, setInvite] = useState(''); const [members, setMembers] = useState<any[]>(org?.members || []);
  const set = (k: string, v: any) => setD((x: any) => ({ ...x, [k]: v }));
  const save = async () => {
    setBusy(true); setError(null);
    try {
      if (org) await portal.grantUpdateOrganisation(org.id, d); else await portal.grantCreateOrganisation(d);
      onDone(org ? 'Organisation details saved.' : `${d.name} added. You manage it, and can invite other members.`);
    } catch (e: any) { setError(e?.message || 'The organisation could not be saved.'); } finally { setBusy(false); }
  };
  const sendInvite = async () => {
    setError(null);
    try { await portal.grantInviteMember(org.id, invite); setMembers([...members, { id: invite, who: invite.trim().toLowerCase(), role: 'member', status: 'pending' }]); setNote(`Invitation recorded. When ${invite.trim()} signs in to the app with that email, they can join.`); setInvite(''); }
    catch (e: any) { setError(e?.message || 'The invitation could not be sent.'); }
  };
  const remove = async (m: any) => { setError(null); try { await portal.grantRemoveMember(org.id, m.id); setMembers(members.filter((x) => x.id !== m.id)); } catch (e: any) { setError(e?.message || 'The member could not be removed.'); } };
  return (
    <Screen title={org ? org.name : 'Add an organisation'} onBack={() => onDone()} footerNote={<Banner kind="error">{error}</Banner>}
      footer={<Button title={org ? 'Save' : 'Add the organisation'} busy={busy} onPress={save} />}>
      <Banner kind="success">{note}</Banner>
      <Field label="Organisation name" required value={d.name} onChangeText={(v) => set('name', v)} />
      <FieldLabel>Kind of organisation</FieldLabel>
      <Select label="Kind of organisation" title="Kind of organisation" value={d.orgType} onChange={(v) => set('orgType', v || 'community')} options={orgTypes.map((t) => ({ value: t, label: t.replace('_', ' ') }))} />
      <Field label="ABN (if it has one)" keyboardType="number-pad" value={d.abn} onChangeText={(v) => set('abn', v)} />
      <Field label="Incorporation number (if incorporated)" value={d.incorporationNumber} onChangeText={(v) => set('incorporationNumber', v)} />
      <Field label="Contact email" keyboardType="email-address" autoCapitalize="none" value={d.email} onChangeText={(v) => set('email', v)} />
      <Field label="Contact phone" keyboardType="phone-pad" value={d.phone} onChangeText={(v) => set('phone', v)} />
      <Field label="Suburb" value={d.suburb} onChangeText={(v) => set('suburb', v)} />
      <Field label="Postcode" keyboardType="number-pad" value={d.postcode} onChangeText={(v) => set('postcode', v)} />
      <CheckRow label="Based in or serving the council's area" value={!!d.inLga} onChange={(v) => set('inLga', v)} />
      {org && <>
        <SectionTitle>Members</SectionTitle>
        <Text style={styles.muted}>Members can work on the organisation's applications and reports. Invite them by the email they sign in to the app with.</Text>
        {members.map((m) => (
          <View key={m.id} style={styles.rowBetween}><Text style={styles.body}>{m.who}{m.role === 'owner' ? ' (manages it)' : m.status === 'pending' ? ' (invited)' : ''}</Text>
            {m.who !== 'You' && <Button title="Remove" variant="ghost" onPress={() => remove(m)} />}</View>
        ))}
        <Field label="Invite by email" keyboardType="email-address" autoCapitalize="none" value={invite} onChangeText={setInvite} />
        <Button title="Invite" variant="ghost" onPress={sendInvite} />
      </>}
    </Screen>
  );
}

function StartForm({ round, organisations, onBack, onStarted }: { round: any; organisations: any[]; onBack: () => void; onStarted: (id: string) => void }) {
  const styles = useStyles();
  const [orgId, setOrgId] = useState<string | null>(organisations.length === 1 ? organisations[0].id : null);
  const [check, setCheck] = useState<any | null>(null); const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null);
  const choose = async (id: string | null) => {
    setOrgId(id); setCheck(null); setError(null);
    if (id) { try { setCheck(await portal.grantCheck(round.id, id)); } catch (e: any) { setError(e?.message || 'The round could not be checked.'); } }
  };
  useFocusEffect(useCallback(() => { if (orgId && !check) choose(orgId); }, []));
  const start = async () => {
    setBusy(true); setError(null);
    try { const r = await portal.grantStart({ roundId: round.id, organisationId: orgId, projectTitle: title || undefined }); onStarted(r.id); }
    catch (e: any) { setError(e?.message || 'The application could not be started.'); } finally { setBusy(false); }
  };
  return (
    <Screen title={round.name} onBack={onBack} footerNote={<Banner kind="error">{error}</Banner>}
      footer={check?.eligible ? <Button title="Start the application" busy={busy} onPress={start} /> : undefined}>
      <Lede>Choose the organisation applying. The app checks the round's rules first, so you know before you start.</Lede>
      <FieldLabel>Organisation</FieldLabel>
      <Select label="Organisation" title="Organisation" value={orgId} onChange={choose} options={organisations.map((o) => ({ value: o.id, label: o.name }))} />
      <Banner kind="success">{check?.eligible ? 'This organisation can apply.' : ''}</Banner>
      {check && (check.eligible
        ? <><Field label="Project name" value={title} onChangeText={setTitle} placeholder="For example, new uniforms for the junior team" /></>
        : <Card style={styles.block}><Text style={styles.bad}>This organisation cannot apply to this round:</Text>{check.reasons.map((r: string, i: number) => <Text key={i} style={styles.body}>{r}</Text>)}</Card>)}
    </Screen>
  );
}

function ApplicationView({ id, home, onBack, onReport }: { id: string; home: any; onBack: (m?: string) => void; onReport: (app: any, acquittal: boolean) => void }) {
  const styles = useStyles();
  const [a, setA] = useState<any | null>(null); const [form, setForm] = useState<any | null | undefined>(undefined);
  const [d, setD] = useState<any>({}); const answers = useRef<Record<string, any>>({});
  const [error, setError] = useState<string | null>(null); const [note, setNote] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const [docType, setDocType] = useState<string | null>(null);
  const take = (x: any) => { setA(x); setD({ projectTitle: x.projectTitle, summary: x.summary || '', amountRequested: x.amountRequested ? String(x.amountRequested) : '', categoryId: x.categoryId, projectStart: x.projectStart ? String(x.projectStart).slice(0, 10) : null, projectEnd: x.projectEnd ? String(x.projectEnd).slice(0, 10) : null }); answers.current = { ...(x.answers || {}) }; };
  const load = useCallback(async () => {
    try { const x = await portal.grantApplication(id); take(x); if (x.canEdit) setForm(await portal.grantRoundForm(x.roundId).catch(() => null)); else setForm(null); }
    catch (e: any) { setError(e?.message || 'The application could not be loaded.'); }
  }, [id]);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const set = (k: string, v: any) => setD((x: any) => ({ ...x, [k]: v }));
  const round = (home?.rounds || []).find((r: any) => r.id === a?.roundId);
  const save = async (quiet = false) => {
    setError(null);
    const x = await portal.grantSave(id, { ...d, amountRequested: d.amountRequested === '' ? undefined : d.amountRequested, answers: answers.current });
    take(x); if (!quiet) setNote('Saved. Anyone in your organisation can carry on from here, on any device.');
  };
  const run = async (f: () => Promise<void>, failMsg: string) => { setBusy(true); setError(null); setNote(null); try { await f(); } catch (e: any) { setError(e?.message || failMsg); } finally { setBusy(false); } };
  const addDoc = () => run(async () => {
    if (!docType) throw new Error('Say what the document is first.');
    const f = await pickDocument(); if (!f) return;
    await portal.grantAddDocument(id, { docType, document: { dataBase64: f.dataBase64, contentType: f.contentType, filename: f.filename } });
    setDocType(null); await load(); setNote('Document added.');
  }, 'The document could not be added.');
  const removeDoc = (doc: any) => run(async () => { await portal.grantRemoveDocument(id, doc.id); await load(); }, 'The document could not be removed.');
  const submit = () => run(async () => { await save(true); const r = await portal.grantSubmit(id); onBack(`Application ${r.reference || a.reference} sent. Keep the reference; the council will let you know the outcome.`); }, 'The application could not be sent.');
  const withdraw = () => run(async () => { await portal.grantWithdraw(id); onBack(`Application ${a.reference} withdrawn.`); }, 'The application could not be withdrawn.');
  const acceptAward = () => run(async () => { await portal.grantAcceptAward(a.award.id); await load(); setNote('Agreement accepted. The council will make the payments as set out.'); }, 'The agreement could not be accepted.');

  if (!a) return <Screen title="Application" onBack={() => onBack()}><Banner kind="error">{error}</Banner>{!error && <Loading label="Loading…" />}</Screen>;
  const w = a.award;
  const docTypes = Object.entries(home?.documentTypes || {}).filter(() => true).map(([value, label]) => ({ value, label: String(label) }));
  return (
    <Screen title={a.projectTitle || a.reference} onBack={() => onBack()} footerNote={<Banner kind="error">{error}</Banner>}
      footer={a.canEdit ? <View style={styles.row}><Button title="Save" variant="ghost" busy={busy} onPress={() => run(() => save(), 'Could not save.')} style={styles.fill} /><Button title="Send the application" busy={busy} onPress={submit} style={styles.fill} /></View> : undefined}>
      <Banner kind="success">{note}</Banner>
      <Text style={styles.muted}>{a.reference}, {a.organisation}. {a.round}. {a.statusLabel}</Text>
      {!!a.eligibilityNote && <Text style={styles.bad}>{a.eligibilityNote}</Text>}
      {!!a.decisionNote && <Text style={styles.body}>{a.decisionNote}</Text>}
      {a.canEdit ? <>
        <Field label="Project name" required value={d.projectTitle} onChangeText={(v) => set('projectTitle', v)} />
        <Field label="What the project is and who it helps" multiline value={d.summary} onChangeText={(v) => set('summary', v)} />
        <Field label={`Amount asked for${round?.maxRequest ? ` (up to ${money(round.maxRequest)})` : ''}`} required keyboardType="decimal-pad" value={d.amountRequested} onChangeText={(v) => set('amountRequested', v)} />
        {!!(round?.categories || []).length && <FieldLabel>Category</FieldLabel>}
        {!!(round?.categories || []).length && <Select label="Category" title="Category" value={d.categoryId} onChange={(v) => set('categoryId', v)} options={round.categories.map((c: any) => ({ value: c.id, label: c.name }))} />}
        <FieldLabel>Project starts</FieldLabel>
        <DateField label="Project starts" value={d.projectStart} onChange={(v) => set('projectStart', v)} />
        <FieldLabel>Project ends</FieldLabel>
        <DateField label="Project ends" value={d.projectEnd} onChange={(v) => set('projectEnd', v)} />
        {form && <><SectionTitle>The round's questions</SectionTitle>
          <DynamicForm def={form} initial={a.answers || {}} onValues={(v) => { answers.current = v; }} submitLabel="Save my answers"
            onSubmit={async (v) => { answers.current = v; await save(true); }} onDone={() => setNote('Answers saved.')} /></>}
      </> : <>
        <Text style={styles.body}>{money(a.amountRequested)} asked for{a.category ? `, ${a.category}` : ''}.</Text>
        {!!a.summary && <Text style={styles.body}>{a.summary}</Text>}
        {(a.documents || []).map((doc: any) => <Text key={doc.id} style={styles.muted}>{doc.docTypeLabel}: {doc.fileName}</Text>)}
      </>}
      {(a.canEdit || ['accepted', 'active'].includes(a.award?.status)) && <>
        <SectionTitle>Documents</SectionTitle>
        {a.canEdit && !!(round?.requiredDocuments || []).length && <Text style={styles.muted}>This round needs: {round.requiredDocuments.map((x: any) => x.label.toLowerCase()).join(', ')}.</Text>}
        {!a.canEdit && <Text style={styles.muted}>Add receipts and reports for your funded project here.</Text>}
        {(a.documents || []).map((doc: any) => <View key={doc.id} style={styles.rowBetween}><Text style={styles.body}>{doc.docTypeLabel}: {doc.fileName}</Text>{a.canEdit && <Button title="Remove" variant="ghost" onPress={() => removeDoc(doc)} />}</View>)}
        <FieldLabel>What the document is</FieldLabel>
        <Select label="What the document is" title="What the document is" value={docType} onChange={setDocType} options={a.canEdit ? docTypes.filter((t) => t.value !== 'report') : docTypes.filter((t) => ['receipt', 'report', 'other'].includes(t.value))} />
        <Button title="Choose a file to add" variant="ghost" onPress={addDoc} />
      </>}
      {a.canWithdraw && !a.canEdit && <Button title="Withdraw the application" variant="ghost" busy={busy} onPress={withdraw} />}
      {a.canWithdraw && a.canEdit && <Button title="Withdraw this draft" variant="ghost" busy={busy} onPress={withdraw} />}
      {w && <>
        <SectionTitle>Your grant</SectionTitle>
        <Text style={styles.body}>{w.reference}: {money(w.amount)}. {w.agreementAcceptedAt ? 'Agreement accepted.' : w.agreementIssuedAt ? 'The council has issued the funding agreement.' : 'The council is preparing the funding agreement.'}</Text>
        {!!w.conditions && <Text style={styles.body}>Conditions: {w.conditions}</Text>}
        {(w.milestones || []).map((m: any) => <Text key={m.id} style={styles.muted}>{m.name}: {money(m.amount)}, {m.status === 'paid' ? `paid ${day(m.paidAt)}` : m.dueDate ? `from ${day(m.dueDate)}` : 'to come'}{m.requiresReport && m.status !== 'paid' ? ', after a progress report' : ''}</Text>)}
        {!!w.acquittalDue && <Text style={styles.muted}>Acquittal due {day(w.acquittalDue)}.</Text>}
        {w.agreementIssuedAt && !w.agreementAcceptedAt && <><Text style={styles.body}>Read the agreement below. Accepting it means your organisation agrees to its conditions.</Text>
          <Card style={styles.block}><Text style={styles.body}>{String(w.agreementBody || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()}</Text></Card>
          <Button title="Accept the agreement" busy={busy} onPress={acceptAward} /></>}
        {(w.reports || []).map((r: any) => <Text key={r.id} style={r.status === 'returned' ? styles.bad : styles.muted}>{r.kind === 'acquittal' ? 'Acquittal' : 'Progress report'} sent {day(r.submittedAt)}: {r.status === 'submitted' ? 'with the council' : r.status}{r.reviewNote ? `. ${r.reviewNote}` : ''}{r.refundInvoiceNumber ? `. ${money(r.unspentAmount)} not spent is invoiced back (${r.refundInvoiceNumber}).` : ''}</Text>)}
        {['accepted', 'active'].includes(w.status) && !(w.reports || []).some((r: any) => r.status === 'submitted') && <View style={styles.row}>
          <Button title="Send a progress report" variant="ghost" onPress={() => onReport(a, false)} style={styles.fill} />
          <Button title="Send the acquittal" variant="ghost" onPress={() => onReport(a, true)} style={styles.fill} /></View>}
      </>}
    </Screen>
  );
}

function ReportForm({ app, acquittal, onBack, onDone }: { app: any; acquittal: boolean; onBack: () => void; onDone: (m: string) => void }) {
  const [body, setBody] = useState(''); const [spent, setSpent] = useState('');
  const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null);
  const send = async () => {
    setBusy(true); setError(null);
    try { await portal.grantReport(app.award.id, { kind: acquittal ? 'acquittal' : 'progress', body, amountSpent: acquittal ? spent : undefined }); onDone(acquittal ? 'Acquittal sent. An officer will review it; any money not spent is invoiced back.' : 'Progress report sent. An officer will review it.'); }
    catch (e: any) { setError(e?.message || 'The report could not be sent.'); } finally { setBusy(false); }
  };
  return (
    <Screen title={acquittal ? 'Acquittal' : 'Progress report'} onBack={onBack} footerNote={<Banner kind="error">{error}</Banner>} footer={<Button title="Send" busy={busy} onPress={send} />}>
      <Lede>{acquittal ? `Tell the council what the ${money(app.award.amount)} grant paid for, and how much was spent. Add receipts as documents on the application.` : 'Tell the council how the project is going.'}</Lede>
      <Field label={acquittal ? 'What was done with the money' : 'Progress so far'} required multiline value={body} onChangeText={setBody} />
      {acquittal && <Field label="Total spent on the project from the grant" required keyboardType="decimal-pad" value={spent} onChangeText={setSpent} />}
    </Screen>
  );
}

const useStyles = makeStyles(() => ({
  block: { marginBottom: spacing(3) },
  name: { ...type.label, color: colors.text, fontSize: fs(16) },
  body: { color: colors.text, fontSize: fs(14), marginTop: spacing(1) },
  muted: { color: colors.textDim, fontSize: fs(13), marginTop: spacing(1) },
  bad: { color: colors.danger, fontSize: fs(14), marginTop: spacing(1) },
  row: { flexDirection: 'row', gap: spacing(2) },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: spacing(1) },
  fill: { flex: 1 },
}));
