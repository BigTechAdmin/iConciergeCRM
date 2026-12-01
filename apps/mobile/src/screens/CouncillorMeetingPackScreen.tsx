import React, { useCallback, useState } from 'react';
import { Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '../components/icons';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, shadow, spacing, type, makeStyles, fs } from '../theme';
import { Banner, EmptyState, Loading, SectionTitle } from '../components/ui';
import { CancelledNotice, ClosedSessionNotice, ConfidentialChip, Fact, Tag, WithheldLine, WithheldNotice } from '../components/governance';
import { Screen } from '../components/Screen';
import { portal } from '../api/portal';
import { noteCouncillorProblem, type CouncillorProblem } from '../auth/councillorAccess';
import { prettyStatus, shortDate } from '../util/format';
import type { MeetingPack, MeetingPackAttachment, MeetingPackItem } from '../api/types';
import type { AppScreenProps } from '../navigation/types';

/* =============================================================================
 * The meeting pack, confidential items included.
 *
 * This is the most sensitive screen in the resident app, and the rules it is
 * built to are worth stating where they are easy to find.
 *
 * 1. CONFIDENTIALITY IS A PROPERTY OF THE ITEM. Every item carries its own
 *    `isConfidential` from the database, and that is what draws the mark. The
 *    agenda has a section called "Confidential Session" and the mark is NOT
 *    taken from it: a confidential notice of motion sits in Notices of Motion,
 *    and an item whose report is made confidential on the Friday keeps the
 *    section it was already in (migration 0205 cascades the flag, not the
 *    section). Reading confidentiality off the heading would have been right
 *    most of the time, which is the worst way for this to be wrong.
 *
 * 2. THIS APP WRITES NOTHING ANYWHERE. There is no share control, no print, no
 *    export, no copy-all, and nothing is written to storage. util/download.ts
 *    exists and is deliberately not imported. The pack is fetched fresh every
 *    time this screen is focused and lives only in this component's state, so
 *    closing the screen is the end of it. The resident app holds no read cache
 *    at all (see util/connectivity.ts), and a meeting pack is the last thing
 *    that should become the exception: a cached pack is a confidential document
 *    sitting in browser storage on a shared home computer, still there after the
 *    councillor's term ends and after the server would have started refusing it.
 *    (The service worker already refuses to cache anything under /api, and says
 *    so at length in pwa/sw.js. This screen relies on that and adds nothing of
 *    its own.) What is NOT done is blocking text selection: it would not stop a
 *    photograph of the screen, and it would break the screen readers and
 *    read-aloud tools a councillor may depend on to read the pack at all. The
 *    rule is that the app offers no way to take the pack out, not that it
 *    pretends a determined person could not.
 *
 *    ---- THE ONE EXCEPTION, WHICH IS A DOCUMENT AND IS SAID OUT LOUD --------
 *
 *    A report is about something. The map, the concept plan, the valuation, the
 *    submission: those are attached to the report, and until this delivery a
 *    councillor could read every word of a committee report and open none of
 *    them, because the files appeared only in the staff business paper. Reading
 *    the recommendation without the plan it recommends is not reading the pack.
 *
 *    So a document can be OPENED, and opening it is the only act in this app
 *    that puts a closed-session paper anywhere but the screen. The server serves
 *    it with the product's inert file headers, which force
 *    `Content-Disposition: attachment` — an uploaded file rendered inline becomes
 *    a page at the serving origin, which is the whole argument in
 *    apps/api/src/common/upload-types.ts and nothing about a councillor makes it
 *    less true. `attachment` means the BROWSER SAVES THE FILE, to wherever that
 *    device puts downloads, which this app does not control and cannot clean up.
 *
 *    Three things follow, and all three are implemented rather than intended:
 *
 *      * It is the councillor's own deliberate act. Nothing is pre-fetched and
 *        nothing is opened on render.
 *      * It is said BEFORE they touch it, in words, beside the list — not in a
 *        footnote after the fact, and not left to be inferred from a download
 *        appearing. A councillor is accountable for what they do with these
 *        papers and cannot be accountable for something nobody told them.
 *      * The bytes never pass through this app. The document is opened by URL,
 *        so it is not fetched into JavaScript and never becomes a `blob:` at this
 *        app's own origin — which would put the file in the app's heap AND defeat
 *        the sandbox CSP the server sent with it. The URL is under /api, so
 *        pwa/sw.js refuses to cache it, and the response carries
 *        `Cache-Control: private, no-store` as well.
 *
 *    What is NOT done is hiding the file behind a copy this app holds. There is
 *    no in-app viewer, and there should not be one: it would mean fetching and
 *    keeping the bytes, which is the thing this screen is built not to do.
 *
 * 3. THE SCREEN'S NAME IS NOT THE BUSINESS. AppHeader writes the screen title
 *    into `document.title` on the web build, and the browser keeps that in its
 *    history and its tab, which are places this app does not control. So the
 *    title is the meeting reference, never an item title.
 *
 * 4. ENTITLEMENT IS THE SERVER'S. It is re-read on this request, not carried on
 *    the session, so a 403 can arrive at any moment. It is explained in a
 *    sentence, not shown as an error.
 *
 * 5. A WITHHELD CLOSED SESSION IS NOT A REFUSAL, AND NOT AN EMPTY AGENDA.
 *    A serving councillor may read any published meeting's PUBLIC agenda,
 *    including a committee's they are not a member of. For that meeting the route
 *    answers 200 with the public half and `confidentialWithheld: true`, and this
 *    screen has to render the public agenda AND one clearly worded notice saying
 *    what is not there and why. An error screen, or an agenda that silently comes
 *    up short, is the ruling not implemented whatever the server did.
 *
 *    The sentence is `confidentialWithheldReason`, rendered as it arrives. There
 *    is no second wording in this file on purpose: the product decided what a
 *    councillor is told, and a client that paraphrases it is a second decision
 *    taken where nobody would look for one.
 *
 *    `confidentialItemsWithheld` is a COUNT and is the only trace the withheld
 *    business leaves anywhere in this app. Not a greyed-out title, not a
 *    placeholder row, not a length. Said out loud all the same, because an agenda
 *    that runs 8.1, 8.3 with no explanation reads as a defect.
 *
 * 6. A WITHHELD DOCUMENT IS THE SAME KIND OF ANSWER. An attachment belongs to a
 *    REPORT and not to a section, so a report carrying a confidential annexure
 *    has attachments nobody can classify from the data, and those go to an
 *    entitled member of the committee and to nobody else (migration 0274). Where
 *    that happens the item carries `attachmentsWithheldReason` and no
 *    `attachments`, and the card shows the sentence through <WithheldLine>, the
 *    same component the voting history and the interest register use. No file
 *    name, no count, no size — the sentence and nothing else.
 * ===========================================================================*/

/** The seeded agenda sections (db/seed/0091_governance_reference.sql). The pack
 *  endpoint returns `sectionCode` and not the council's own label for it, so a
 *  council that has renamed a section, or added one, gets the code tidied into
 *  English rather than a label from the wrong council. */
const SECTIONS: Record<string, string> = {
  opening: 'Opening of Meeting and Acknowledgement of Country',
  apologies: 'Apologies and Applications for Leave of Absence',
  interests: 'Disclosures of Interest',
  confirmation: 'Confirmation of Minutes',
  mayoral_minute: 'Mayoral Minutes',
  notice_of_motion: 'Notices of Motion',
  question: 'Questions With Notice',
  report: 'Reports to Council',
  late_item: 'Late Items',
  confidential: 'Confidential Session',
  closure: 'Closure',
};

export function CouncillorMeetingPackScreen({ route }: AppScreenProps<'CouncillorMeetingPack'>) {
  const styles = useStyles();
  const { id, reference } = route.params;
  const [pack, setPack] = useState<MeetingPack | null>(null);
  const [problem, setProblem] = useState<CouncillorProblem | null>(null);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try {
      setProblem(null);
      setPack(await portal.councillorMeetingPack(id));
    } catch (e) {
      setProblem(noteCouncillorProblem(e));
      setPack(null);
    }
  }, [id]);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  // Pull to refresh, because this screen can fail without a way back to itself:
  // a councillor whose train went into a tunnel mid-load would otherwise have to
  // go back to the list and in again to try the same request a second time.
  const onRefresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };

  const items = pack?.items ?? [];
  const confidential = items.filter((i) => i.isConfidential).length;

  return (
    <Screen title={`Meeting pack${reference ? ` · ${reference}` : ''}`} refreshing={refreshing} onRefresh={onRefresh}>
      {/* Both a refusal and a not-yet are ordinary answers with a plain next
          step, so neither gets a red box. Only a real failure does. */}
      <Banner kind="error">{problem?.kind === 'failed' ? problem.message : null}</Banner>

      {/* ---- Mounted here, above everything, and ALWAYS -----------------------
          Both of these are live regions, and both are on the screen before the
          fetch that gives them anything to say. Rendered inside the `pack ?`
          branch below they would be created together with their first sentence,
          which is a region assistive technology was never watching — so a blind
          councillor would be told nothing about a cancellation or about half a
          meeting being missing (WCAG 4.1.3). Empty they draw nothing.

          Above the meeting's own heading rather than below it, because "you are
          not a member of this committee" is the frame for everything under it. */}
      <CancelledNotice cancelled={pack?.isCancelled} papers={!!pack?.agendaPublishedAt} />
      <WithheldNotice
        reason={pack?.confidentialWithheld ? pack.confidentialWithheldReason : null}
        itemsWithheld={pack?.confidentialItemsWithheld}
      />

      {problem && problem.kind !== 'failed' ? (
        <EmptyState
          icon={<Ionicons name={problem.kind === 'not-entitled' ? 'lock-closed-outline' : 'time-outline'} size={44} color={colors.brandLight} />}
          title={problem.kind === 'not-entitled' ? 'This area is for serving councillors' : 'Your papers are not out yet'}
          body={problem.message}
        />
      ) : pack === null && !problem ? (
        <Loading label="Loading your pack…" />
      ) : pack ? (
        <>
          <View style={styles.head}>
            <Text style={styles.kind}>{pack.meetingTypeName}</Text>
            <Text style={styles.title}>{pack.title}</Text>
            {/* WHICH BODY IS MEETING, said rather than inferred from the title.
                A committee's meetings and the council's own were indistinguishable
                on this screen, and "which committee is this?" is the question the
                whole membership rule turns on. */}
            {!!pack.committeeName && (
              <Text style={styles.committee}>
                {pack.committeeName}
                {pack.committeeCode ? ` (${pack.committeeCode})` : ''}
              </Text>
            )}
            <View style={styles.facts}>
              <Fact label="Date" value={shortDate(pack.meetingDate)} />
              <Fact label="Starts" value={pack.startTime} />
              <Fact label="Where" value={pack.location} />
              <Fact label="Quorum" value={pack.quorumRequired ? `${pack.quorumRequired} members` : null} />
            </View>
          </View>

          {confidential > 0 && <ClosedSessionNotice count={confidential} />}

          <SectionTitle>{pack.confidentialWithheld ? 'Public agenda' : 'Agenda'}</SectionTitle>
          {items.length === 0 ? (
            /* TWO DIFFERENT EMPTIES, and telling a councillor the wrong one is
               how ruling 3 breaks in the last two lines of the screen. A meeting
               whose whole agenda is closed business has a PUBLIC agenda with
               nothing on it — which is not "the governance team published an
               empty agenda", and sending a councillor to ring them about a
               working system is the dead end the ruling exists to stop. The
               notice above already says why; this says what it means for the
               list they are looking at. */
            pack.confidentialWithheld && pack.confidentialItemsWithheld > 0 ? (
              <EmptyState
                icon={<Ionicons name="lock-closed-outline" size={40} color={colors.brandLight} />}
                title="Every item here is confidential"
                body={pack.confidentialItemsWithheld === 1
                  ? 'The one item on this agenda is closed-session business, so there is no public agenda to show. The notice above says why, and who to ask.'
                  : `All ${pack.confidentialItemsWithheld} items on this agenda are closed-session business, so there is no public agenda to show. The notice above says why, and who to ask.`}
              />
            ) : (
              <EmptyState
                icon={<Ionicons name="list-outline" size={40} color={colors.brandLight} />}
                title="Nothing on this agenda yet"
                body="The agenda has been published with no items on it. If that looks wrong, ask the governance team."
              />
            )
          ) : (
            items.map((it, i) => (
              <View key={it.id}>
                {/* The section caption appears when the running order moves on.
                    It is a heading for the reader, and nothing on this screen
                    reads confidentiality from it. */}
                {(i === 0 || items[i - 1].sectionCode !== it.sectionCode) && (
                  <Text accessibilityRole="header" aria-level={2} style={styles.sectionCaption}>
                    {SECTIONS[it.sectionCode] || prettyStatus(it.sectionCode)}
                  </Text>
                )}
                <ItemCard
                  item={it}
                  expanded={!!open[it.id]}
                  onToggle={() => setOpen((o) => ({ ...o, [it.id]: !o[it.id] }))}
                />
              </View>
            ))
          )}

          {/* ---- WHO WAS IN THE ROOM ------------------------------------
              The first page of every set of council minutes, and it was not in
              this app at all. Shown to a non-member too: attendance is
              published, and withholding it would be stricter than the minutes
              the council itself puts out. */}
          {!!pack.attendance?.length && (
            <>
              <SectionTitle>Attendance</SectionTitle>
              <View style={styles.card}>
                {pack.attendance.map((a) => (
                  <View key={a.councillorId} style={styles.attendRow}>
                    <Text style={styles.attendName}>
                      {a.office === 'Councillor' ? `Cr ${a.name}` : `${a.office} ${a.name}`}
                      {a.ward ? ` (${a.ward})` : ''}
                    </Text>
                    <Text style={[styles.attendStatus, a.status !== 'present' && styles.attendAway]}>
                      {prettyStatus(a.status)}
                      {a.leftAt && a.status === 'present' ? ' · left early' : ''}
                    </Text>
                  </View>
                ))}
              </View>
            </>
          )}

          {/* ---- WHO DECLARED AN INTEREST ------------------------------- */}
          {!!pack.declarations?.length && (
            <>
              <SectionTitle>Interests declared at this meeting</SectionTitle>
              {pack.declarations.map((d) => (
                <View key={d.id} style={styles.card}>
                  <Text style={styles.itemTitle}>
                    {d.office === 'Councillor' ? `Cr ${d.councillorName}` : `${d.office} ${d.councillorName}`}
                    {d.itemNo ? ` — item ${d.itemNo}` : ''}
                  </Text>
                  {!!d.itemTitle && <Text style={styles.body}>{d.itemTitle}</Text>}
                  <Text style={styles.body}>
                    {prettyStatus(d.interestKind || 'interest')} interest{d.nature ? `: ${d.nature}` : ''}
                  </Text>
                  {!!d.actionTaken && <Text style={styles.declAction}>What they did: {prettyStatus(d.actionTaken)}</Text>}
                </View>
              ))}
            </>
          )}

          {/* ---- MINUTES, AND WHETHER THEY ARE THE RECORD YET -----------
              The heading used to say "Minutes" for a draft that the body had not
              confirmed, which is the one thing about a set of minutes a
              councillor would act on. The server names the state and writes the
              sentence; this renders it rather than deciding a second time. */}
          <SectionTitle>
            {pack.confidentialWithheld ? 'Public minutes' : 'Minutes'}
            {pack.minutesStatus === 'published_unconfirmed' ? ' (draft)' : ''}
          </SectionTitle>
          <Text style={[styles.minutesNote, pack.minutesStatus === 'published_unconfirmed' && styles.minutesDraft]}>
            {pack.minutesNote}
          </Text>
          {pack.minutes?.map((mi, i) => (
            <View key={`${mi.itemNo || 'm'}-${i}`} style={[styles.card, mi.isConfidential && styles.cardConfidential]}>
              <Text style={styles.itemTitle}>{[mi.itemNo, mi.title].filter(Boolean).join('. ')}</Text>
              {mi.isConfidential && <View style={styles.chips}><ConfidentialChip /></View>}
              {!!mi.body && <Text style={styles.body}>{mi.body}</Text>}
            </View>
          ))}

          {/* ---- AND WHETHER WHAT WAS RESOLVED IS BEING DONE -------------
              The oversight half of the job. An action is carried out by an
              OFFICER, so the name here is theirs: a councillor is not being
              handed a task, they are being told whether the resolution they
              voted for has been carried out, and whether it is late. */}
          {!!pack.actions?.length && (
            <>
              <SectionTitle>Actions arising</SectionTitle>
              {pack.actions.map((a) => (
                <View key={a.id} style={[styles.card, a.isConfidential && styles.cardConfidential]}>
                  <Text style={styles.itemTitle}>
                    {[a.reference, a.title].filter(Boolean).join(' — ')}
                  </Text>
                  <View style={styles.chips}>
                    {a.isConfidential && <ConfidentialChip />}
                    <Tag
                      text={a.isOverdue ? 'Overdue' : prettyStatus(a.status)}
                      fg={a.isOverdue ? colors.warn : colors.textDim}
                      bg={a.isOverdue ? colors.warnBg : colors.line}
                    />
                  </View>
                  {!!a.detail && <Text style={styles.body}>{a.detail}</Text>}
                  <Text style={styles.actionMeta}>
                    {[
                      a.resolutionNo ? `Resolution ${a.resolutionNo}` : null,
                      a.assignedTo ? `With ${a.assignedTo}${a.assignedPosition ? `, ${a.assignedPosition}` : ''}` : null,
                      a.dueDate ? `Due ${String(a.dueDate).slice(0, 10)}` : null,
                      a.completedAt ? `Completed ${String(a.completedAt).slice(0, 10)}` : null,
                    ].filter(Boolean).join(' · ')}
                  </Text>
                </View>
              ))}
            </>
          )}

          {/* The footnote no longer claims that nothing can leave, because an
              attached document can: saying otherwise would be the app telling a
              councillor something untrue about their own papers. What it says
              instead is exactly what holds — the pack itself is never saved, the
              only thing that leaves is a document they choose to open, and a
              document that will not open means a stale signature rather than a
              broken pack. */}
          <Text style={styles.footNote}>
            {pack.confidentialWithheld
              ? 'This is the public agenda for the meeting, the same business paper anybody may read. It is loaded fresh each time you open it and is not saved to this device.'
              : 'This pack is yours as a serving councillor and is loaded fresh each time you open it. Nothing here is saved to this device except a document you choose to open, which your device saves with its other downloads.'}
            {' '}If a document will not open, pull down to refresh this pack and try it again.
          </Text>
        </>
      ) : null}
    </Screen>
  );
}

function ItemCard({ item, expanded, onToggle }: { item: MeetingPackItem; expanded: boolean; onToggle: () => void }) {
  const styles = useStyles();
  const sections = (item.sections || []).filter((s) => (s.body || '').trim());
  const heading = [item.itemNo, item.title].filter(Boolean).join('. ');
  const ground = [item.closureGroundCode, item.closureGroundName].filter(Boolean).join(', ');

  return (
    <View style={[styles.card, item.isConfidential && styles.cardConfidential]}>
      <Text accessibilityRole="header" aria-level={3} style={styles.itemTitle}>{heading}</Text>

      {(item.isConfidential || item.isLateItem || item.status !== 'not_reached') && (
        <View style={styles.chips}>
          {/* The mark sits on the item, above everything else about it, so it is
              read before the business is. */}
          {item.isConfidential && <ConfidentialChip ground={item.closureGroundCode} />}
          {item.isLateItem && <Tag text="Late item" fg={colors.warn} bg={colors.warnBg} />}
          {item.status !== 'not_reached' && <Tag text={prettyStatus(item.status)} />}
        </View>
      )}

      {item.isConfidential && (
        <Text style={styles.ground}>
          Closed session{ground ? ` under ${ground}` : ''}. It is not in the public business paper or the
          public minutes.{item.confidentialReason ? ` Recorded reason: ${item.confidentialReason}` : ''}
        </Text>
      )}

      {(!!item.department || !!item.reportReference) && (
        <Text style={styles.meta}>{[item.reportReference, item.department].filter(Boolean).join(' · ')}</Text>
      )}

      {!!item.summary && <Text style={styles.body}>{item.summary}</Text>}

      <Documents item={item} />

      {sections.length > 0 && (
        <>
          <Pressable
            onPress={onToggle}
            accessibilityRole="button"
            // The name says which item is being opened. Eleven buttons all
            // called "Show the report" are eleven identical rows in a screen
            // reader's controls list, with nothing to choose between them.
            accessibilityLabel={`${expanded ? 'Hide' : 'Show'} the report for ${heading}`}
            accessibilityState={{ expanded }}
            aria-expanded={expanded}
            style={({ pressed }) => [styles.toggle, pressed && styles.pressed]}
          >
            <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} size={16} color={colors.brand} />
            <Text style={styles.toggleText}>{expanded ? 'Hide the report' : `Show the report (${sections.length} section${sections.length === 1 ? '' : 's'})`}</Text>
          </Pressable>
          {expanded && sections.map((s, i) => (
            <View key={i} style={styles.reportSection}>
              {!!s.heading && <Text style={styles.reportHeading}>{s.heading}</Text>}
              <Text style={styles.body}>{s.body}</Text>
            </View>
          ))}
        </>
      )}
    </View>
  );
}

/**
 * The documents one report is about, or the one sentence saying they are not here.
 *
 * ---- WHY EACH FILE IS A LINK AND NOT A FETCH -----------------------------
 *
 * `Linking.openURL` hands the address to the platform: a new tab on the web
 * build, the system browser on iOS and Android. The bytes therefore never enter
 * this app. Fetching them instead and calling URL.createObjectURL would put a
 * closed-session document in this app's heap and open it AT THIS APP'S OWN
 * ORIGIN, which defeats the sandbox CSP the server sends with it and is the exact
 * construction apps/api/src/common/upload-types.ts was written to stop.
 *
 * accessibilityRole="link" rather than "button", because that is what it is: it
 * leaves the app. A screen reader saying "button" would promise something that
 * happens here.
 *
 * ---- THE SENTENCE BEFORE THE LIST, NOT AFTER IT ---------------------------
 *
 * The server sends these files with `Content-Disposition: attachment`, so the
 * browser SAVES them. That is the one way a closed-session paper leaves this app,
 * and a councillor is accountable for it, so the line above the list says so in
 * plain words before there is anything to tap. It is not a warning styled as an
 * error — nothing has gone wrong — and it is not a footnote, because a footnote
 * after the fact is a disclosure nobody read.
 *
 * ---- 44 BY 44, WITH REAL HEIGHT ------------------------------------------
 *
 * Every row has minHeight 44 and vertical padding that reaches it on one line, and
 * the icon column is a fixed 28 inside a row whose own height carries the target.
 * React Native Web's Pressable IGNORES hitSlop, so a control that relies on
 * hitSlop to reach 44 is a control that is 30 high in the build councillors
 * actually use; the accessibility gate refuses those and it is right to.
 *
 * ---- NEVER COLOUR ALONE --------------------------------------------------
 *
 * The brand colour marks the row as tappable, and so do the document icon, the
 * underlined file name and the accessible name. The size and type are a separate
 * grey line rather than a tint on the same text.
 */
function Documents({ item }: { item: MeetingPackItem }) {
  const styles = useStyles();
  const files = item.attachments || [];
  if (!files.length) return <WithheldLine reason={item.attachmentsWithheldReason} />;
  return (
    <View style={styles.docs}>
      <Text accessibilityRole="header" aria-level={4} style={styles.docsHead}>
        {files.length === 1 ? 'Attached document' : `${files.length} attached documents`}
      </Text>
      {/* Said before they can tap, for the reason in the comment above. */}
      <Text style={styles.docsNote}>
        Opening one of these hands it to this device, which saves it where it saves any other download. That is
        outside this app, so please delete it when you have finished with it.
      </Text>
      {files.map((f) => <Document key={f.id} file={f} heading={item.title} />)}
    </View>
  );
}

/** How big the file is, in the units a person uses. Not a precise figure: what a
 *  councillor needs to know is whether this is a page or a plan set. */
function fileSize(bytes: number): string {
  if (!bytes || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** The file type, in words rather than as a MIME string. An unknown type is
 *  described by its extension, and a file with neither is simply not described:
 *  "application/octet-stream" tells a councillor nothing. */
function fileKind(contentType: string, fileName: string): string {
  const c = (contentType || '').toLowerCase().split(';')[0].trim();
  if (c === 'application/pdf') return 'PDF';
  if (c.startsWith('image/')) return 'Image';
  if (c === 'text/csv') return 'Spreadsheet (CSV)';
  if (c === 'text/plain') return 'Text';
  if (c.includes('spreadsheet') || c.includes('ms-excel')) return 'Spreadsheet';
  if (c.includes('wordprocessing') || c === 'application/msword') return 'Word document';
  const ext = (fileName.match(/\.([A-Za-z0-9]{1,5})$/) || [])[1];
  return ext ? ext.toUpperCase() : '';
}

function Document({ file, heading }: { file: MeetingPackAttachment; heading: string }) {
  const styles = useStyles();
  const facts = [fileKind(file.contentType, file.fileName), fileSize(file.byteSize)].filter(Boolean).join(' · ');
  const open = () => {
    /* Best-effort and deliberately silent on failure: an expired signature, a
       closed tab or a platform that refused the navigation are all the same thing
       to a councillor, and the honest fix for every one of them is the same — pull
       down to refresh the pack, which the footnote says. A red error box would
       claim the pack was broken when it is not. */
    Linking.openURL(portal.councillorAttachmentUri(file.url)).catch(() => {});
  };
  return (
    <Pressable
      onPress={open}
      accessibilityRole="link"
      // The accessible name carries the file, the item it belongs to and what
      // tapping does. Four rows all called "Open document" are four identical
      // entries in a screen reader's list with nothing to choose between them.
      accessibilityLabel={`Open ${file.fileName}${facts ? `, ${facts}` : ''}, attached to ${heading}. It will be saved to this device.`}
      style={({ pressed }) => [styles.doc, pressed && styles.pressedFade]}
    >
      <Ionicons name="document-attach-outline" size={18} color={colors.brand} style={styles.docIcon} />
      <View style={styles.docText}>
        <Text style={styles.docName}>{file.fileName}</Text>
        {!!facts && <Text style={styles.docMeta}>{facts}</Text>}
      </View>
    </Pressable>
  );
}

const useStyles = makeStyles(() => ({
  head: { marginBottom: spacing(2) },
  kind: { ...type.label, color: colors.brand, textTransform: 'uppercase', letterSpacing: 0.5 },
  title: { ...type.h2, color: colors.text, marginTop: 2 },
  committee: { color: colors.brand, fontSize: fs(13.5), fontWeight: '600', marginTop: spacing(2) },
  facts: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing(4), marginTop: spacing(3) },
  sectionCaption: { ...type.label, color: colors.textDim, textTransform: 'uppercase', letterSpacing: 0.6, marginTop: spacing(3), marginBottom: spacing(2) },
  card: { backgroundColor: colors.card, borderRadius: radius.md, padding: spacing(4), marginBottom: spacing(3), ...shadow.card },
  // A left edge in the danger colour, alongside the chip and the sentence. The
  // colour is the last of the three to carry the meaning, never the only one
  // (WCAG 1.4.1).
  cardConfidential: { borderLeftWidth: 3, borderLeftColor: colors.danger },
  itemTitle: { fontSize: fs(15.5), fontWeight: '700', color: colors.text, lineHeight: 21 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: spacing(2) },
  ground: { color: colors.danger, fontSize: fs(12.5), lineHeight: 18, marginTop: spacing(2) },
  meta: { color: colors.textDim, fontSize: fs(12.5), marginTop: spacing(2) },
  body: { color: colors.text, fontSize: fs(14), lineHeight: 21, marginTop: spacing(2) },
  /* 44 HIGH, LIKE THE DOCUMENT ROWS BELOW IT.
     This was `paddingVertical: 6` and nothing else, which rendered 29 high in
     the shipped bundle — measured, not guessed. The long note on the document
     rows argues the 44 rule at length and the control DIRECTLY ABOVE them, the
     one a councillor taps to read the report at all, was the shortest target on
     the screen. It cleared the 24-pixel WCAG 2.5.8 minimum the gate enforces,
     which is exactly why nothing said anything: a rule set at the legal floor
     does not notice a control that is merely awkward. `alignSelf: flex-start`
     keeps the target the width of its own label rather than the whole card, so
     a wider tap area is not bought by swallowing taps meant for the report. */
  toggle: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    alignSelf: 'flex-start', minHeight: 44, paddingVertical: spacing(2), paddingRight: spacing(2),
    marginTop: spacing(2),
  },
  toggleText: { color: colors.brand, fontSize: fs(13.5), fontWeight: '600' },
  reportSection: { marginTop: spacing(3), borderTopWidth: 1, borderTopColor: colors.line, paddingTop: spacing(2) },
  reportHeading: { ...type.label, color: colors.text },
  footNote: { color: colors.textDim, fontSize: fs(12.5), lineHeight: 18, marginTop: spacing(2) },
  /* Attendance, declarations and actions arising — the three things a
     councillor is entitled to that the pack did not carry. */
  attendRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: spacing(2), paddingVertical: 3 },
  attendName: { color: colors.text, fontSize: fs(14), flexShrink: 1 },
  attendStatus: { color: colors.textDim, fontSize: fs(13) },
  attendAway: { color: colors.warn },
  declAction: { color: colors.text, fontSize: fs(13.5), marginTop: 4, fontWeight: '600' },
  actionMeta: { color: colors.textDim, fontSize: fs(12.5), lineHeight: 18, marginTop: 4 },
  /* The server writes the sentence; this only decides how loudly to say it. An
     unconfirmed set of minutes is a draft record, and that is the one thing
     about a set of minutes a councillor would act on. */
  minutesNote: { color: colors.textDim, fontSize: fs(12.5), lineHeight: 18, marginBottom: spacing(1) },
  minutesDraft: { color: colors.warn, fontWeight: '600' },
  docs: { marginTop: spacing(3), borderTopWidth: 1, borderTopColor: colors.line, paddingTop: spacing(2) },
  docsHead: { ...type.label, color: colors.text },
  docsNote: { color: colors.textDim, fontSize: fs(12), lineHeight: 17, marginTop: 2, marginBottom: spacing(1) },
  /* 44 high with real padding, never hitSlop: React Native Web's Pressable
     ignores hitSlop, so the web build a councillor uses would get a 30-high
     target. `alignSelf: flex-start` is deliberately NOT set — the row is full
     width, so the whole line is tappable rather than only the text. */
  doc: {
    flexDirection: 'row', alignItems: 'center', gap: spacing(2),
    minHeight: 44, paddingVertical: spacing(2), paddingHorizontal: spacing(2),
    marginTop: spacing(1), borderRadius: radius.sm, backgroundColor: colors.brandDim,
  },
  docIcon: { width: 28, height: 28, textAlign: 'center', textAlignVertical: 'center', lineHeight: 28 },
  docText: { flex: 1 },
  /* Underlined as well as coloured, so the affordance survives a councillor who
     cannot distinguish the brand colour from the body text (WCAG 1.4.1). */
  docName: { color: colors.brand, fontSize: fs(13.5), fontWeight: '600', textDecorationLine: 'underline', lineHeight: 19 },
  docMeta: { color: colors.textDim, fontSize: fs(11.5), marginTop: 1 },
  /* moved from inline styles (Styling R3) */
  pressed: { opacity: 0.8 },
  pressedFade: { opacity: 0.75 },
}));
