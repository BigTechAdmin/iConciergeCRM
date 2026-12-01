import { ReactNode, useEffect, useRef, useState } from 'react';
import {
  encryptionAdmin,
  type AttachmentCheckFinding, type AttachmentEncryptionColumn, type AttachmentEncryptionStatus,
  type AttachmentEncryptResult, type AttachmentRelocateResult, type AttachmentStorageColumn,
  type AttachmentStorageStatus, type AttachmentStoreCheck, type AttachmentStoreCheckRecord,
  type SecretHealth, type SecretRotateResult,
} from './api';
import { INK, BD, fmtDateTime, useFlash, StatusChip, type StatusTone, cssVars, cssPx } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { ScreenTabs } from './ScreenTabs';
import { DataGrid, GridCol } from './DataGrid';
/* The product's one question dialog: role, focus trap, Escape, and room for
 * what a browser `confirm` had nowhere to put. See Dialog.tsx. */
import { useConfirm } from './Dialog';
import './styles/screens/batch6.css';

/* =============================================================================
 * Administration → Encryption at Rest & Attachment Storage.
 *
 * WHAT THIS SCREEN IS FOR, IN ONE SENTENCE: a council running LGERP off a zip on
 * one Windows box has no shell and no runbook habit, so this is the page that
 * answers, in words, whether their data is actually encrypted, how much of it
 * still is not, and whether anything is already sealed under a key this server
 * no longer has.
 *
 * FOUR THINGS THE SHAPE OF THIS SCREEN IS TRYING TO SAY
 * -----------------------------------------------------------------------------
 * 1. THE THREE QUESTIONS COME IN THE ORDER OF THEIR CONSEQUENCE, and the last is
 *    the worst. "Is it on" can be fixed this afternoon. "How much is converted"
 *    is a job you work off over a week. "Is anything sealed under a key we no
 *    longer have" is the difference between still being able to fix it and
 *    finding out six months later, so it is drawn as its own block with its own
 *    sentence and it is never collapsed, never a number on its own.
 *
 * 2. A BATCH IS NOT THE JOB. Converting and relocating are bounded passes, on
 *    purpose, so that a council on one machine is never left with something
 *    enormous running that they cannot see and cannot stop. So nothing here ever
 *    says "finished" because a pass succeeded. The words come off `remaining`,
 *    the pass counter stays on the screen, and the button keeps saying "run it
 *    again" until the count is zero.
 *
 * 3. ROTATING THE KEY IS NOT A CONFIRM BOX. It re-seals every stored credential
 *    under a new key, and the keyring file that key lives in is NOT in the
 *    database backup. So what will happen, and what must be backed up first, are
 *    on the screen before the control is, and the word the API already demands
 *    has to be typed rather than clicked.
 *
 * 4. AN ORPHAN IS A PERSON'S JOB, NOT A NUMBER. The database and the file store
 *    disagreeing is the failure external storage creates and the one a pg_dump
 *    cannot see. Every finding is drawn with the API's own advice beside it,
 *    because "3 orphans" tells a council nothing they can act on.
 *
 * CHROME: ScreenTitleBar + moduleHeader, and the register chrome is GridChrome's,
 * drawn by <DataGrid>. Colour comes from the brand tokens in ui.ts, never a hex.
 * The two exceptions are amber and red as warning colours, the same rule
 * RecordsExport and EdrmsDropFolder follow.
 * ===========================================================================*/

/** A quiet chip. Fixed meanings rather than a palette a council configures.
 *  Amber and red are warning colours, so they stay literals. Every chip carries
 *  WORDS: nothing on this screen means anything by its colour alone. */
/* THE SIX TONE NAMES THIS SCREEN USED, IN THE KIT'S VOCABULARY.
 *
 * What was here was a `chip(tone)` builder returning CSS: radius 10, 11px, and
 * its own amber, its own red, its own grey and a 1px border of each — one of ten
 * near-identical copies across the records screens, and between them a third of
 * the nine ambers and nine reds the census counted. The tone NAMES were already
 * the right idea, so they are all that is left: every call site keeps whatever
 * conditional it had and the shared chip decides how it is painted.
 */
const TONE_OF: Record<string, StatusTone> = {
  brand: 'progress', plain: 'neutral', warn: 'warning', bad: 'bad', stop: 'bad',
  off: 'neutral', good: 'good',
};
const toneOf = (t: string | null | undefined): StatusTone => TONE_OF[String(t)] || 'neutral';

const AMBER_INK = 'var(--lg-orange-700)';
const AMBER_EDGE = 'var(--lg-amber-150)';
const AMBER_WASH = 'var(--lg-grey-50-14)';
const RED_INK = 'var(--lg-red-650-3)';
const RED_EDGE = 'var(--lg-red-150-3)';
const RED_WASH = 'var(--lg-grey-50-11)';

// Locale-pinned: this called toLocaleString() with no locale, which is the
// WORKSTATION's locale, so a machine set to US English showed month/day. See
// fmtDateTime in ui.ts.
// 'Never' is kept: on a last-run timestamp it says more than a dash does.
const when = (v: string | null | undefined) => (v ? fmtDateTime(v) : 'Never');
const num = (v: number | string | null | undefined) => Number(v ?? 0).toLocaleString();

/** Bytes a person can read. An officer deciding whether a pass is reasonable is
 *  not doing division. */
function humanBytes(v: number | string | null | undefined): string {
  const n = Number(v ?? 0);
  if (!Number.isFinite(n) || n <= 0) return '0 bytes';
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB'];
  let i = 0; let x = n;
  while (x >= 1024 && i < units.length - 1) { x /= 1024; i += 1; }
  return `${i === 0 ? x : x.toFixed(x < 10 ? 1 : 0)} ${units[i]}`;
}

const STORE_LABEL: Record<string, string> = {
  database: 'In the database',
  filesystem: 'On a file share',
  object_store: 'In an object store',
};

/** What one batch converts or moves. Deliberately small: the whole argument for
 *  a bounded pass is that a council can watch it and stop it. The server clamps
 *  anything outside 1 to 2000 anyway. */
const BATCH_SIZES = [50, 200, 500, 1000, 2000];

/** A pass that has been run from this screen. Kept in the component so the
 *  history of a working session is visible: a council works a corpus off over
 *  several passes and "the last one said 400 left" is the only progress there is. */
type Pass = { n: number; at: string; done: number; failed: number; remaining: number };

export function EncryptionAtRest() {
  const [secrets, setSecrets] = useState<SecretHealth | null>(null);
  const [enc, setEnc] = useState<AttachmentEncryptionStatus | null>(null);
  const [store, setStore] = useState<AttachmentStorageStatus | null>(null);
  const [check, setCheck] = useState<AttachmentStoreCheck | null>(null);
  const [recorded, setRecorded] = useState<AttachmentStoreCheckRecord | null>(null);

  const [encBatch, setEncBatch] = useState(200);
  const [encPasses, setEncPasses] = useState<Pass[]>([]);
  const [encUnreadable, setEncUnreadable] = useState<string[]>([]);

  const [moveBatch, setMoveBatch] = useState(200);
  const [moveDir, setMoveDir] = useState<'external' | 'database'>('external');
  const [movePasses, setMovePasses] = useState<Pass[]>([]);
  const [moveFailures, setMoveFailures] = useState<AttachmentRelocateResult['failures']>(undefined);

  const [rotateOpen, setRotateOpen] = useState(false);
  const [rotateWord, setRotateWord] = useState('');
  const [rotated, setRotated] = useState<SecretRotateResult | null>(null);

  const [busy, setBusy] = useState<'' | 'load' | 'encrypt' | 'relocate' | 'check' | 'rotate'>('');
  /* The confirmation is the shared one now: one duration for the whole product,
     and the hook clears it on unmount, which is what this screen's own
     `flashTimer` ref was doing by hand. Its 9 seconds was the longest of the
     nine different lengths of time the product showed the same kind of
     sentence for. */
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const [err, setErr] = useState<string | null>(null);
  /* One error per FETCH, not one for the screen. `err` above is the banner for
   * whatever the officer just pressed; these two belong to the two registers,
   * because those registers are reloaded after a pass and a refused reload used
   * to leave the previous pass's counts on screen with nothing saying they were
   * stale. On this screen that is the difference between "no file tables on this
   * install" and "we could not ask", and a council acts on the first by doing
   * nothing. */
  const [encErr, setEncErr] = useState<string | null>(null);
  const [storeErr, setStoreErr] = useState<string | null>(null);
  const { ask, node: confirmNode } = useConfirm();

  const rotateBtn = useRef<HTMLButtonElement | null>(null);
  const rotateInput = useRef<HTMLInputElement | null>(null);
  const rotateWasOpen = useRef(false);
  const encResult = useRef<HTMLDivElement | null>(null);
  const moveResult = useRef<HTMLDivElement | null>(null);
  const checkResult = useRef<HTMLDivElement | null>(null);

  const flash = (m: string) => { setErr(null); setFlash(m); };
  const fail = (e: unknown) => setErr((e as { message?: string })?.message || String(e));

  const loadSecrets = () => encryptionAdmin.secrets().then(setSecrets).catch(fail);
  const loadEnc = () => encryptionAdmin.attachmentEncryption()
    .then((e) => { setEnc(e); setEncErr(null); })
    .catch((e) => { setEncErr((e as { message?: string })?.message || String(e)); fail(e); });
  const loadStore = () => encryptionAdmin.storage()
    .then((s) => { setStore(s); setRecorded(s.lastCheck); setStoreErr(null); })
    .catch((e) => { setStoreErr((e as { message?: string })?.message || String(e)); fail(e); });

  useEffect(() => {
    setBusy('load');
    void Promise.all([loadSecrets(), loadEnc(), loadStore()]).finally(() => setBusy(''));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* Opening the rotation block moves focus into it, because the block is the
   * warning: a keyboard user who pressed the trigger and was left where they
   * were would reach the typed confirmation having been read none of it. */
  /* Both directions run AFTER the render that adds or removes the block: on the
   * way back out the trigger button does not exist yet at the moment the state
   * is set, and focusing a ref that is still null would drop the keyboard user
   * on the document body. */
  useEffect(() => {
    if (rotateOpen) { rotateWasOpen.current = true; rotateInput.current?.focus(); return; }
    if (rotateWasOpen.current) { rotateWasOpen.current = false; rotateBtn.current?.focus(); }
  }, [rotateOpen]);

  const closeRotate = () => { setRotateOpen(false); setRotateWord(''); };

  // ===========================================================================
  //  Actions
  // ===========================================================================

  const doEncrypt = async () => {
    setBusy('encrypt'); setErr(null);
    try {
      const r: AttachmentEncryptResult = await encryptionAdmin.encryptBatch(encBatch);
      if (!r.ok) { setErr(r.message); return; }
      setEncPasses((p) => [...p, {
        n: p.length + 1, at: new Date().toISOString(),
        done: r.sealed ?? 0, failed: r.skipped ?? 0, remaining: r.remaining ?? 0,
      }]);
      if (r.unreadable?.length) setEncUnreadable(r.unreadable);
      flash(r.message);
      await loadEnc();
      encResult.current?.focus();
    } catch (e) { fail(e); }
    finally { setBusy(''); }
  };

  const doRelocate = async () => {
    const where = moveDir === 'external' ? (store?.location || 'the configured store') : 'the database';
    if (await ask({
      title: `Move up to ${moveBatch.toLocaleString()} file(s) into ${where}?`,
      consequence: `The bytes of up to ${moveBatch.toLocaleString()} attachments are copied into ${where} and the old copy is released once each one is confirmed written. Every file stays readable the whole time and afterwards, so nothing is lost and stopping costs nothing.\n\n`
        + 'This is one bounded pass, not the whole job. It is not finished until the count left to move reaches zero, so expect to run it again.',
      confirmLabel: 'Run the move',
    }) === null) return;
    setBusy('relocate'); setErr(null); setMoveFailures(undefined);
    try {
      const r = await encryptionAdmin.relocateBatch(moveDir, moveBatch);
      if (!r.ok) { setErr(r.message); return; }
      setMovePasses((p) => [...p, {
        n: p.length + 1, at: new Date().toISOString(),
        done: r.moved, failed: r.failed, remaining: r.remaining,
      }]);
      setMoveFailures(r.failures);
      flash(r.message);
      await loadStore();
      moveResult.current?.focus();
    } catch (e) { fail(e); }
    finally { setBusy(''); }
  };

  const doCheck = async () => {
    setBusy('check'); setErr(null);
    try {
      const r = await encryptionAdmin.runStoreCheck({ limit: 500, orphans: true });
      setCheck(r);
      flash(r.message);
      await loadStore();
      checkResult.current?.focus();
    } catch (e) { fail(e); }
    finally { setBusy(''); }
  };

  const doRotate = async () => {
    setBusy('rotate'); setErr(null);
    try {
      const r = await encryptionAdmin.rotate();
      setRotated(r);
      if (!r.ok) { setErr(r.message); return; }
      flash(r.message);
      await Promise.all([loadSecrets(), loadEnc()]);
    } catch (e) { fail(e); }
    finally { setBusy(''); closeRotate(); }
  };

  // ===========================================================================
  //  Derived
  // ===========================================================================

  const keyring = enc?.keyring ?? secrets?.key ?? null;
  const unreadableSecrets = (secrets?.secrets ?? []).filter((s) => s.stored && !s.readable);
  const lostKeyTrouble = !!keyring?.error || unreadableSecrets.length > 0 || encUnreadable.length > 0;
  const running = busy !== '';
  const pending = enc?.pending ?? 0;
  const encDone = !!enc?.enabled && pending === 0;
  const lastEncPass = encPasses[encPasses.length - 1] ?? null;
  const lastMovePass = movePasses[movePasses.length - 1] ?? null;
  /* The recorded row and a sweep that has just run are DIFFERENT SHAPES, so the
   * screen reads whichever it actually has rather than pretending they are one
   * object. What a person wants is the freshest, which is the run if there is one. */
  const checkMissing = check ? check.missing : recorded?.missing ?? 0;
  const checkOrphans = check ? check.orphans : recorded?.orphans ?? 0;
  const checkMismatch = check ? check.mismatches : recorded?.mismatches ?? 0;
  const findings: AttachmentCheckFinding[] = check ? check.findings : (recorded?.findings ?? []);

  const encCols: GridCol[] = [
    { key: 'label', label: 'What is stored there', value: (c: AttachmentEncryptionColumn) => c.label },
    { key: 'table', label: 'Table', width: 210, defaultHidden: true, value: (c: AttachmentEncryptionColumn) => `${c.table}.${c.column}` },
    { key: 'total', label: 'Files', width: 100, align: 'right', value: (c: AttachmentEncryptionColumn) => Number(c.total ?? 0) },
    {
      key: 'sealed', label: 'Encrypted', width: 110, align: 'right',
      render: (c: AttachmentEncryptionColumn) => <span className="lg-text-ink">{num(c.sealed)}</span>,
      value: (c: AttachmentEncryptionColumn) => Number(c.sealed ?? 0),
    },
    {
      key: 'notEncrypted', label: 'Not encrypted', width: 130, align: 'right',
      render: (c: AttachmentEncryptionColumn) => (c.notEncrypted
        ? <StatusChip label={<>{num(c.notEncrypted)} to convert</>} tone="warning" />
        : <span className="lg-text-muted">None</span>),
      value: (c: AttachmentEncryptionColumn) => Number(c.notEncrypted ?? 0),
    },
    {
      key: 'underOldKey', label: 'Under an older key', width: 160, align: 'right',
      render: (c: AttachmentEncryptionColumn) => (c.underOldKey
        ? <StatusChip label={<>{num(c.underOldKey)} to re-key</>} tone="warning" />
        : <span className="lg-text-muted">None</span>),
      value: (c: AttachmentEncryptionColumn) => Number(c.underOldKey ?? 0),
    },
    {
      key: 'error', label: 'Note', width: 260,
      render: (c: AttachmentEncryptionColumn) => (c.error
        ? <span className="lg-fs-sm lg-text-muted">This install has no such table, so there is nothing here to convert.</span>
        : <span className="lg-text-muted">Nothing to note</span>),
      value: (c: AttachmentEncryptionColumn) => c.error || '',
    },
  ];

  const storeCols: GridCol[] = [
    { key: 'label', label: 'What is stored there', value: (c: AttachmentStorageColumn) => c.label },
    { key: 'table', label: 'Table', width: 210, defaultHidden: true, value: (c: AttachmentStorageColumn) => `${c.table}.${c.column}` },
    { key: 'inDatabase', label: 'In the database', width: 140, align: 'right', value: (c: AttachmentStorageColumn) => Number(c.inDatabase ?? 0) },
    { key: 'onFilesystem', label: 'On a file share', width: 140, align: 'right', value: (c: AttachmentStorageColumn) => Number(c.onFilesystem ?? 0) },
    { key: 'inObjectStore', label: 'In an object store', width: 150, align: 'right', value: (c: AttachmentStorageColumn) => Number(c.inObjectStore ?? 0) },
    {
      key: 'databaseBytes', label: 'Size in the database', width: 170, align: 'right',
      render: (c: AttachmentStorageColumn) => humanBytes(c.databaseBytes),
      value: (c: AttachmentStorageColumn) => Number(c.databaseBytes ?? 0),
    },
  ];

  const findingCols: GridCol[] = [
    {
      key: 'kind', label: 'What disagrees', width: 190,
      render: (f: AttachmentCheckFinding) => <StatusChip label={f.kind === 'missing' ? 'The file is not there' : f.kind === 'orphan' ? 'Nothing points at it' : 'The wrong size'} tone={toneOf(f.kind === 'orphan' ? 'warn' : 'bad')} />,
      value: (f: AttachmentCheckFinding) => f.kind,
    },
    { key: 'key', label: 'Stored as', width: 280, render: (f: AttachmentCheckFinding) => <code className="lg-fs-sm">{f.key}</code>, value: (f: AttachmentCheckFinding) => f.key },
    {
      key: 'where', label: 'Where it belongs', width: 210, defaultHidden: true,
      value: (f: AttachmentCheckFinding) => (f.table ? `${f.table}.${f.column} ${f.rowId ?? ''}`.trim() : ''),
    },
    { key: 'detail', label: 'What the check found', render: (f: AttachmentCheckFinding) => <span className="lg-fs-md lg-text-ink lg-encryption-at-rest__text">{f.detail}</span>, value: (f: AttachmentCheckFinding) => f.detail },
    { key: 'advice', label: 'What to do about it', render: (f: AttachmentCheckFinding) => <span className="lg-fs-md lg-text-ink lg-encryption-at-rest__text">{f.advice}</span>, value: (f: AttachmentCheckFinding) => f.advice },
  ];

  // ===========================================================================
  //  Render
  // ===========================================================================

  return (
    <div className="lg-app">
      {confirmNode}
      <ScreenTitleBar {...moduleHeader('Administration', 'Encryption & Attachment Storage')} />
      <div className="lg-p-5">
        {flashRegion}
        {err && <div className="lg-err" role="alert">{err}</div>}

        {/* ---- TWO TABS, AND WHY THE SPLIT IS HERE ---------------------
            This screen is a sequence, not a pile: "three questions, in the
            order they cost you" is the whole shape of it, and the third — is
            anything already sealed under a key this server no longer has — is
            the one that stops being fixable if nobody looks. So the three stay
            together, in order, on the tab that opens.

            What moved is the half nobody reads while answering them: rotating
            the key, choosing where the bytes live, and running the reconcile.
            Those are deliberate acts somebody comes here to DO, and each was
            three screens of scrolling below the answers. Chunking the
            questions themselves would have made this screen calmer by hiding
            the thing it exists to say, which is the one trade ScreenTabs'
            own header warns against. */}
        <ScreenTabs remember="admin.encryption" tabs={[
          { key: 'state', label: 'Is it working', render: () => (
            <>
        <div className="lg-mb-4 lg-fs-md lg-text-muted lg-encryption-at-rest__col">
          <b>Three questions, in the order they cost you.</b> Is encryption actually on. How much of what you already
          had is converted. And whether anything is already sealed under a key this server no longer has, which is the
          one that stops being fixable if nobody looks. Underneath them is where the bytes physically live, whether
          that place can be reached, and whether it still agrees with the database.
        </div>

        {/* ================================================================
            THE KEY ITSELF
            A fingerprint, not a key. It is here because every answer below
            is an answer ABOUT this key, and because "is this the same key as
            the other server's" is the question a restore turns into.
            ============================================================== */}
        <div className={`lg-p-4 lg-mb-4 lg-encryption-at-rest__block lg-encryption-at-rest__div-i1 ${(keyring?.error) ? 'lg-encryption-at-rest__div-i1--v1a' : 'lg-encryption-at-rest__div-i1--v1b'}`}>
          <div className="lg-group-head lg-encryption-at-rest__block-2">The key this server is using</div>
          {!keyring ? <div className="lg-text-muted">Loading the keyring.</div> : (
            <>
              <div className="lg-flex lg-wrap lg-gap-7 lg-mb-3">
                <Figure label="Key fingerprint" value={keyring.activeKeyId ? <code>{keyring.activeKeyId}</code> : 'No key loaded'}
                  tone={keyring.activeKeyId ? 'plain' : 'bad'} />
                <Figure label="Keys in the keyring" value={num(keyring.keyCount)} />
                <Figure label="Where it comes from" value={keyring.source} />
                <Figure label="Keyring file" value={keyring.path ? <code className="lg-fs-sm">{keyring.path}</code> : 'Held in the environment file'} />
              </div>
              {keyring.error && (
                <div className="lg-fs-md lg-text-ink lg-encryption-at-rest__card" role="alert">
                  <StatusChip label="The keyring could not be read" tone="bad" />{' '}
                  <span className="lg-fw-700 lg-encryption-at-rest__text-2">{keyring.error}</span>
                  <div className="lg-mt-2 lg-text-ink">
                    Nothing can be sealed or unsealed while this is true. Restore the keyring file from wherever it was
                    backed up and restart the server. Do not re-enter credentials and do not run a conversion pass until
                    it is back: both would be writing over the only copy of something with a key that is not the one
                    that sealed it.
                  </div>
                </div>
              )}
              <div className="lg-mt-3 lg-fs-md lg-text-muted lg-encryption-at-rest__col">
                That fingerprint is twelve characters of identity and nothing else. It is enough to tell you whether
                this server and another one hold the same key, and useless for anything else. <b>The keyring file is
                not in your database backup.</b> If your backup routine copies the database and nothing else, then a
                restore onto a new machine gives you every row and none of the five things below.
              </div>
            </>
          )}
        </div>

        {/* ================================================================
            QUESTION 1 OF 3. IS IT ON?
            The empty state carries the argument: a council with encryption
            off gets what switching it on would mean, not a blank panel.
            ============================================================== */}
        <div className="lg-p-4 lg-mb-4 lg-encryption-at-rest__card-2">
          <div className="lg-group-head lg-encryption-at-rest__block-3">Question 1 of 3. Is encryption actually on?</div>
          {!enc ? <div className="lg-text-muted">Asking the server.</div> : enc.enabled ? (
            <>
              <div className="lg-fs-lg lg-fw-700 lg-text-ink lg-mb-2 lg-encryption-at-rest__text">
                <StatusChip label="On" tone="progress" />{' '}
                Every file uploaded from now on is encrypted before it is stored.
              </div>
              <div className="lg-fs-md lg-text-muted lg-encryption-at-rest__col">
                That covers new uploads only. What was already there is question 2, and turning this on did not convert
                any of it. Keep the keyring file backed up somewhere the database backup does not live: with encryption
                on, losing it means losing every attachment permanently, and no support call can undo that.
              </div>
            </>
          ) : (
            <>
              <div className="lg-fs-lg lg-fw-700 lg-text-ink lg-mb-2 lg-encryption-at-rest__text">
                <StatusChip label="Off" tone="warning" />{' '}
                Photographs, certificates and HR documents are stored as plain bytes in the database.
              </div>
              <div className="lg-mb-3 lg-fs-md lg-text-ink lg-encryption-at-rest__card-3">
                <b>What switching it on would mean.</b> Anybody who can read a copy of the database file, a backup tape
                or a stolen disk can open every resident photograph in it today. With encryption on they get
                ciphertext, and the key lives in a separate file. In exchange, that file becomes as important as the
                backup itself: lose it and the attachments are gone for good, because there is no recovery path and
                there is not meant to be one.
              </div>
              <div className="lg-fs-md lg-text-muted lg-encryption-at-rest__col">
                It is switched on in the server's own configuration file, not from a browser: set
                <code> ATTACHMENT_ENCRYPTION=on</code> in <code>.env</code> and restart the API. <b>Back up the keyring
                file first.</b> Read RUNBOOK section 7.1 before you do it. Once it is on, come back here and work
                question 2 off in passes.
              </div>
              {!!enc.columns.length && (
                <div className="lg-mt-3 lg-fs-md lg-text-muted lg-encryption-at-rest__col">
                  There are <b>{num(enc.columns.reduce((n, c) => n + (c.total ?? 0), 0))}</b> stored file(s) that this
                  would apply to.
                </div>
              )}
            </>
          )}
        </div>

        {/* ================================================================
            QUESTION 2 OF 3. HOW MUCH IS CONVERTED?
            A bounded pass, run until it says zero. The pass history stays on
            the screen so a council can see progress ACROSS passes, and
            nothing here says "finished" because one batch succeeded.
            ============================================================== */}
        <div className="lg-p-4 lg-mb-4 lg-encryption-at-rest__card-2">
          <div className="lg-group-head lg-encryption-at-rest__block-3">Question 2 of 3. How much of what you already had is converted?</div>
          {!enc ? <div className="lg-text-muted">Asking the server.</div> : (
            <>
              <div className="lg-fs-lg lg-fw-700 lg-text-ink lg-mb-2 lg-encryption-at-rest__text" role="status" aria-live="polite">
                {encDone ? (
                  <><StatusChip label="Nothing left" tone="progress" />{' '}Every stored attachment is encrypted under the current key.</>
                ) : (
                  <><StatusChip label={<>{num(pending)} still to convert</>} tone={toneOf(enc.enabled ? 'warn' : 'off')} />{' '}
                    {enc.enabled
                      ? 'These are files that are either not encrypted at all, or sealed under an older key.'
                      : 'Nothing can be converted while encryption is off. Answer question 1 first.'}</>
                )}
              </div>
              <div className="lg-flex lg-wrap lg-gap-7 lg-mb-3">
                <Figure label="Left to convert" value={num(pending)} tone={pending ? 'warn' : 'plain'} />
                <Figure label="Converted in total" value={num(enc.sweep?.sealedTotal ?? 0)} />
                <Figure label="Last pass" value={when(enc.sweep?.lastRunAt)} />
                <Figure label="Files held outside the database" value={num(enc.externalFiles)} />
              </div>

              {/* ---- WHY EACH NAME REPEATS THE WORDS ON SCREEN FIRST ---------
                  Every chooser on this screen sits inside a <label> whose text
                  is short ("Files per pass", "Move files") and carries an
                  aria-label that explains it properly. The aria-label OVERRIDES
                  the label, so the name a voice-control user has to say was a
                  sentence that appears nowhere on the screen: "click Files per
                  pass" matched nothing (WCAG 2.5.3 Label in Name, Level A). The
                  criterion asks for the visible words to be INSIDE the spoken
                  name, not instead of it, so each name now begins with the
                  label's own words and explains itself after them. */}
              <div className="lg-flex lg-wrap lg-gap-3 lg-items-center lg-mb-3">
                <label className="lg-fs-md lg-text-muted lg-fw-600">
                  Files per pass{' '}
                  <select className="lg-input lg-mb-0 lg-fs-md lg-encryption-at-rest__select"
                    value={encBatch} disabled={running}
                    aria-label="Files per pass, how many files one conversion pass converts"
                    onChange={(e) => setEncBatch(Number(e.target.value))}>
                    {BATCH_SIZES.map((n) => <option key={n} value={n}>{n.toLocaleString()}</option>)}
                  </select>
                </label>
                {/* LEFT DEAD DELIBERATELY: `!enc.enabled` is encryption switched off, stated by
                    the toggle and the sentences on this panel, and `pending === 0` is nothing
                    left to re-encrypt, which the count beside it says. Neither is a field with a
                    value to supply. */}
                <button className="lg-btn" title="Switch encryption on first, and there must be files still left to convert." disabled={running || !enc.enabled || pending === 0}
                  onClick={() => { void doEncrypt(); }}>
                  {busy === 'encrypt' ? 'Converting this pass…'
                    : encPasses.length ? 'Run another pass' : 'Convert one pass'}
                </button>
                {busy === 'encrypt' && (
                  <span className="lg-fs-md lg-text-muted" role="status" aria-live="polite">
                    One pass is running. It is safe to stop between passes: every file is readable at every instant,
                    whether it has been converted or not.
                  </span>
                )}
              </div>
              <div className="lg-fs-md lg-text-muted lg-encryption-at-rest__col">
                <b>One pass is not the job.</b> The work is bounded on purpose, so that a council on a single machine is
                never left with something enormous running that they cannot see and cannot stop. Run it again until the
                count left to convert reaches zero. Running it twice is harmless, and two people running it at once
                waste effort but cannot damage anything.
              </div>

              {/* ---- Progress ACROSS passes ------------------------------ */}
              {!!encPasses.length && (
                <div ref={encResult} tabIndex={-1} role="status" aria-live="polite"
                  className="lg-mt-4 lg-pt-3 lg-encryption-at-rest__box">
                  <div className="lg-group-head lg-encryption-at-rest__block-2">
                    Passes run from this screen ({encPasses.length})
                  </div>
                  <ul className="lg-p-0 lg-fs-md lg-text-ink lg-encryption-at-rest__list">
                    {encPasses.map((p) => (
                      <li key={p.n} className="lg-mb-1">
                        <b>Pass {p.n}</b> at {fmtDateTime(p.at)}: {num(p.done)} converted, {num(p.failed)} skipped,{' '}
                        <b className={`${(p.remaining) ? 'lg-encryption-at-rest__b-i2--v1a' : 'lg-encryption-at-rest__b-i2--v1b'}`}>{num(p.remaining)} left</b>.
                      </li>
                    ))}
                  </ul>
                  <div className="lg-mt-2 lg-fs-md lg-text-muted lg-encryption-at-rest__col">
                    {lastEncPass && lastEncPass.remaining > 0
                      ? `Not finished. ${num(lastEncPass.remaining)} file(s) are still to convert, so run another pass.`
                      : 'The last pass reported nothing left. That, and only that, is what finished means here.'}
                  </div>
                </div>
              )}

              {/* ---- Per table ------------------------------------------ */}
              <div className="lg-mt-4">
                {/* Rows emptied when the reload was refused, so the previous
                    pass's counts cannot sit underneath the failure as if they
                    were current. */}
                <DataGrid gridId="enc-columns" columns={encCols} rows={encErr ? [] : enc.columns} error={encErr}
                  empty="No file tables were found on this install." />
              </div>
            </>
          )}
        </div>

        {/* ================================================================
            QUESTION 3 OF 3. IS ANYTHING SEALED UNDER A KEY WE NO LONGER HAVE?
            The worst of the three, so it gets its own block and its own
            sentence, and it says what it CANNOT know as plainly as what it
            can.
            ============================================================== */}
        <div className={`lg-p-4 lg-mb-4 lg-encryption-at-rest__block lg-encryption-at-rest__div-i1 ${(lostKeyTrouble) ? 'lg-encryption-at-rest__div-i3--v1a' : 'lg-encryption-at-rest__div-i3--v1b'}`}>
          <div className="lg-group-head lg-encryption-at-rest__block-3">Question 3 of 3. Is anything sealed under a key this server no longer has?</div>
          <div className="lg-mb-3 lg-fs-md lg-text-muted lg-encryption-at-rest__col">
            This is the one that stops being fixable. A value sealed under a key that is gone is not recoverable by
            anybody, so the difference between finding out today and finding out in six months is the difference
            between restoring a keyring file and telling somebody their photograph is gone.
          </div>
          {!secrets ? <div className="lg-text-muted">Asking the server.</div> : (
            <>
              <div className="lg-fs-lg lg-fw-700 lg-text-ink lg-mb-2 lg-encryption-at-rest__text" role="status" aria-live="polite">
                {lostKeyTrouble ? (
                  <><StatusChip label="Yes, and it needs somebody today" tone="bad" />{' '}
                    {unreadableSecrets.length
                      ? `${unreadableSecrets.length} stored credential(s) cannot be decrypted on this server.`
                      : 'Something stored here cannot be decrypted on this server.'}</>
                ) : secrets.mode === 'legacy' ? (
                  <><StatusChip label="Not yet encrypted at all" tone="warning" />{' '}
                    This database has not run migration 0195, so the stored credentials are in clear text rather than
                    sealed under anything.</>
                ) : (
                  <><StatusChip label="No" tone="progress" />{' '}
                    Every stored credential this server holds can be read with the key it has.</>
                )}
              </div>

              <table className="lg-table lg-encryption-at-rest__table">
                <thead>
                  <tr>
                    <th className="lg-th--last">What is protected</th>
                    <th className="lg-th--last">Is one stored?</th>
                    <th className="lg-th--last">Can this server read it?</th>
                    <th className="lg-th--last">What to do</th>
                  </tr>
                </thead>
                <tbody>
                  {secrets.secrets.map((s) => (
                    <tr key={s.key}>
                      <td className="lg-td"><b>{s.label}</b></td>
                      <td className="lg-td">{s.stored ? 'Stored' : <span className="lg-text-muted">Not configured</span>}</td>
                      <td className="lg-td">
                        {!s.stored ? <span className="lg-text-muted">Nothing to read</span>
                          : s.readable ? <StatusChip label="Readable" tone="progress" />
                            : <StatusChip label="Cannot be decrypted" tone="bad" />}
                      </td>
                      <td className="lg-td lg-fs-md lg-encryption-at-rest__text">
                        {!s.stored ? <span className="lg-text-muted">Nothing</span>
                          : s.readable ? <span className="lg-text-muted">Nothing</span>
                            : <span className="lg-encryption-at-rest__text-2">
                                Restore the keyring file that sealed it, or re-enter this credential on its own settings
                                screen. {s.detail ? `The server says: ${s.detail}.` : ''}
                              </span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>

              <div className="lg-mt-3 lg-fs-md lg-text-muted lg-encryption-at-rest__col">
                When one of these cannot be read, the symptoms do not look related to each other or to a key: mail stops
                going out, single sign-on fails at the token step, AI intake quietly falls back to keyword matching,
                push goes silent and somebody's second factor is refused. They have one cause and one fix.
              </div>

              {/* ---- Attachments: what this page cannot know on its own --- */}
              <div className={`lg-mt-3 lg-encryption-at-rest__block-4 lg-encryption-at-rest__div-i4 ${(encUnreadable.length) ? 'lg-encryption-at-rest__div-i4--v1a' : 'lg-encryption-at-rest__div-i4--v1b'}`} style={cssVars({ '--lg-encryption-at-rest-i4-border': cssPx(`1px solid ${encUnreadable.length ? RED_EDGE : BD}`) })}>
                <div className="lg-fs-md lg-fw-700 lg-text-ink lg-mb-2">Attachments sealed under a lost key</div>
                {encUnreadable.length ? (
                  <>
                    <div className="lg-fs-md lg-fw-700 lg-mb-2 lg-encryption-at-rest__text-3">
                      The last conversion pass could not open {encUnreadable.length} file(s). They were counted and left
                      exactly as they are. Nothing has overwritten them.
                    </div>
                    <ul className="lg-p-0 lg-fs-sm lg-text-ink lg-encryption-at-rest__list-2">
                      {encUnreadable.map((u) => <li key={u} className="lg-mb-1"><code>{u}</code></li>)}
                    </ul>
                    <div className="lg-mt-2 lg-text-ink lg-fs-md lg-encryption-at-rest__col-2">
                      Do not delete them and do not run anything that would rewrite them. Restore the keyring that
                      sealed them, add it back to the keyring file, and convert again.
                    </div>
                  </>
                ) : (
                  <div className="lg-fs-md lg-text-muted lg-encryption-at-rest__col">
                    A file that cannot be opened is only discovered by trying to open it, so this cannot be counted from
                    a status page. A conversion pass reports any it could not read, and skips them rather than writing
                    over them. If you have never run a pass on this server, run one above: the answer for attachments
                    comes from there.
                  </div>
                )}
              </div>
            </>
          )}
        </div>
            </>
          ) },
          { key: 'setup', label: 'The key, the store, and the reconcile', render: () => (
            <>
        {/* ================================================================
            ROTATING THE KEY
            Not a confirm box. What happens, what must be backed up first,
            what it does NOT do, and then the word the API already demands.
            ============================================================== */}
        <div className="lg-p-4 lg-mb-4 lg-encryption-at-rest__card-4">
          <div className="lg-group-head lg-encryption-at-rest__block-3">Change the encryption key</div>
          <div className="lg-mb-3 lg-fs-md lg-text-muted lg-encryption-at-rest__col">
            The realistic reason to do this is that the keyring file was on a laptop that was stolen. It is not a
            routine maintenance task and there is no schedule that asks for it.
          </div>
          <div className="lg-mb-3 lg-fs-md lg-text-ink lg-encryption-at-rest__card-3">
            <div className="lg-fw-700 lg-text-ink lg-mb-2">What will happen</div>
            <ul className="lg-p-0 lg-encryption-at-rest__list-3">
              <li>A new key is minted, and it becomes the key everything is sealed under from that moment.</li>
              <li>Every stored credential is re-sealed under it, in one transaction. Any that cannot be read are
                counted and left alone rather than overwritten.</li>
              <li><b>The old key stays in the keyring.</b> Nothing already stored becomes unreadable, which is what
                makes this safe to press.</li>
              <li><b>Attachments are not re-keyed by this.</b> Every photograph and document still opens, because the
                old key is still there. Re-sealing them under the new key is question 2 above, run until it reports
                nothing left. Keep the old key until it does.</li>
            </ul>
            <div className="lg-fw-700 lg-text-ink lg-encryption-at-rest__block-5">What must be done first</div>
            <div className="lg-text-ink">
              <b>Back up the keyring file, and back it up again afterwards, because it changes.</b> Your database backup
              does not contain it. A council that rotates without a backup and then loses the new key has lost the
              data, and there is no support call that recovers it.
            </div>
          </div>

          {!rotateOpen ? (
            <button ref={rotateBtn} className="lg-btn--ghost" disabled={running || secrets?.mode === 'legacy'}
              onClick={() => { setRotateOpen(true); setRotated(null); }}>
              Change the encryption key
            </button>
          ) : (
            <div className="lg-p-4 lg-encryption-at-rest__card-5">
              <div className="lg-fs-base lg-fw-700 lg-text-ink lg-mb-2">
                Type ROTATE to confirm you have a backup of the keyring file
              </div>
              <label htmlFor="rotate-word" className="lg-block lg-fs-md lg-text-ink lg-mb-2 lg-encryption-at-rest__label">
                This re-seals every stored credential under a new key. The word is asked for rather than a button
                clicked because this is the kind of control that gets pressed by somebody who came here looking for the
                status page.
              </label>
              <input id="rotate-word" ref={rotateInput} className="lg-input lg-mb-3 lg-encryption-at-rest__input-i5"
                value={rotateWord} autoComplete="off" spellCheck={false}
                onChange={(e) => setRotateWord(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); closeRotate(); } }} />
              <div className="lg-flex lg-gap-3 lg-wrap">
                <button className="lg-btn" disabled={running || rotateWord.trim().toUpperCase() !== 'ROTATE'}
                  onClick={() => { void doRotate(); }}>
                  {busy === 'rotate' ? 'Rotating…' : 'Rotate the key now'}
                </button>
                <button className="lg-btn--ghost" disabled={running} onClick={closeRotate}>Cancel</button>
              </div>
            </div>
          )}

          {secrets?.mode === 'legacy' && (
            <div className="lg-mt-3 lg-fs-md lg-text-muted lg-encryption-at-rest__col">
              There is nothing to rotate yet: this database has not run migration 0195, so the stored credentials are
              not encrypted at all.
            </div>
          )}

          {rotated && (
            <div className="lg-mt-3 lg-fs-md lg-text-ink lg-encryption-at-rest__card-6" role="status" aria-live="polite">
              <b>{rotated.ok ? 'The key was changed.' : 'The key was not changed.'}</b>{' '}
              {rotated.message}
              {rotated.ok && (
                <div className="lg-flex lg-wrap lg-gap-6 lg-mt-3">
                  <Figure label="New key fingerprint" value={<code>{rotated.keyId}</code>} />
                  <Figure label="Previous key" value={rotated.previous ? <code>{rotated.previous}</code> : 'None'} />
                  <Figure label="Credentials re-sealed" value={num(rotated.resealed)} />
                  <Figure label="Could not be read" value={num(rotated.failed)} tone={rotated.failed ? 'warn' : 'plain'} />
                </div>
              )}
            </div>
          )}
        </div>

        {/* ================================================================
            WHERE THE BYTES ACTUALLY LIVE
            ============================================================== */}
        <div className="lg-p-4 lg-mb-4 lg-encryption-at-rest__card-2">
          <div className="lg-group-head lg-encryption-at-rest__block-3">Where the files are stored</div>
          {!store ? <div className="lg-text-muted">Asking the server.</div> : (
            <>
              <div className="lg-flex lg-wrap lg-gap-7 lg-mb-3">
                <Figure label="New uploads go" value={STORE_LABEL[store.configured] ?? store.configured} />
                <Figure label="Where that is" value={store.location ? <code className="lg-fs-sm">{store.location}</code> : 'The database itself'} />
                <Figure label="Files in the database" value={num(store.inDatabase)} />
                <Figure label="Files held outside it" value={num(store.external)} />
                <Figure label="Size held in the database" value={humanBytes(store.databaseBytes)} />
              </div>

              <div className={`lg-mb-3 lg-encryption-at-rest__div-i10 ${((store.probe.ok)) ? 'lg-encryption-at-rest__div-i10--v1a' : 'lg-encryption-at-rest__div-i10--v1b'}`}
                role={store.probe.ok ? 'status' : 'alert'}>
                <StatusChip label={store.configured === 'database' ? 'No external store to reach'
                    : store.probe.ok ? 'The store answered' : 'The store could not be reached'} tone={toneOf(store.probe.ok ? 'brand' : 'bad')} />{' '}
                <span className={`${(store.probe.ok) ? 'lg-encryption-at-rest__span-i6--v1a' : 'lg-encryption-at-rest__span-i6--v1b'}`}>{store.probe.detail}</span>
                <div className="lg-mt-2 lg-text-ink lg-fs-md lg-encryption-at-rest__col-2">
                  That check writes a small file and reads it back rather than looking at the folder, because a share
                  that has gone read only, a bucket whose credentials were rotated and a disk with no space left all
                  look fine to a folder listing and all fail an upload.
                </div>
              </div>

              <div className="lg-fs-md lg-text-ink lg-mb-3 lg-encryption-at-rest__col">{store.message}</div>

              {store.configured === 'database' ? (
                /* THE EMPTY STATE CARRIES THE ARGUMENT. A council with everything
                   in the database is not shown an empty mover: they are shown what
                   moving would buy them and what it would cost them. */
                <div className="lg-mb-3 lg-fs-md lg-text-ink lg-encryption-at-rest__card-6">
                  <b>Everything is in the database, and for most councils that is the right answer.</b> One{' '}
                  <code>pg_dump</code> is the whole backup, a row and its bytes are written together so they cannot
                  disagree, and there is no second thing to restore. Moving files to a share or a bucket is worth it
                  when the database has grown past what your backup window can carry. It buys you a smaller database
                  and it costs you a second thing that has to be backed up, reachable and consistent, which is what the
                  check at the bottom of this screen exists for. It is configured in the server's own file
                  (<code>ATTACHMENT_STORAGE</code>, with <code>ATTACHMENT_DIR</code> or the S3 settings), not from a
                  browser, and then the history is moved in passes from here.
                </div>
              ) : (
                <div className="lg-flex lg-wrap lg-gap-3 lg-items-center lg-mb-3">
                  <label className="lg-fs-md lg-text-muted lg-fw-600">
                    Move files{' '}
                    <select className="lg-input lg-mb-0 lg-fs-md lg-encryption-at-rest__select"
                      value={moveDir} disabled={running}
                      aria-label="Move files, which way one relocation pass moves them"
                      onChange={(e) => setMoveDir(e.target.value === 'database' ? 'database' : 'external')}>
                      <option value="external">Out of the database, into {STORE_LABEL[store.configured]?.toLowerCase() ?? store.configured}</option>
                      <option value="database">Back into the database</option>
                    </select>
                  </label>
                  <label className="lg-fs-md lg-text-muted lg-fw-600">
                    Files per pass{' '}
                    <select className="lg-input lg-mb-0 lg-fs-md lg-encryption-at-rest__select"
                      value={moveBatch} disabled={running}
                      aria-label="Files per pass, how many files one relocation pass moves"
                      onChange={(e) => setMoveBatch(Number(e.target.value))}>
                      {BATCH_SIZES.map((n) => <option key={n} value={n}>{n.toLocaleString()}</option>)}
                    </select>
                  </label>
                  <button className="lg-btn" disabled={running} onClick={() => { void doRelocate(); }}>
                    {busy === 'relocate' ? 'Moving this pass…' : movePasses.length ? 'Run another pass' : 'Move one pass'}
                  </button>
                </div>
              )}

              <div className="lg-fs-md lg-text-muted lg-encryption-at-rest__col">
                <b>Moving is a pass, not a job, and it goes both ways.</b> A council that tries a share and finds out it
                was one machine's local disk that nothing backs up must be able to bring the files home, so the other
                direction is offered on the same control. Every pass leaves every file readable, which is what makes
                stopping free. Thumbnails stay in the database in every mode on purpose: they are read on every list
                render and moving them would turn one query into that query plus a round trip per row.
              </div>

              {!!movePasses.length && (
                <div ref={moveResult} tabIndex={-1} role="status" aria-live="polite"
                  className="lg-mt-4 lg-pt-3 lg-encryption-at-rest__box">
                  <div className="lg-group-head lg-encryption-at-rest__block-2">Passes run from this screen ({movePasses.length})</div>
                  <ul className="lg-p-0 lg-fs-md lg-text-ink lg-encryption-at-rest__list">
                    {movePasses.map((p) => (
                      <li key={p.n} className="lg-mb-1">
                        <b>Pass {p.n}</b> at {fmtDateTime(p.at)}: {num(p.done)} moved, {num(p.failed)} could not be,{' '}
                        <b className={`${(p.remaining) ? 'lg-encryption-at-rest__b-i7--v1a' : 'lg-encryption-at-rest__b-i7--v1b'}`}>{num(p.remaining)} left</b>.
                      </li>
                    ))}
                  </ul>
                  <div className="lg-mt-2 lg-fs-md lg-text-muted lg-encryption-at-rest__col">
                    {lastMovePass && lastMovePass.remaining > 0
                      ? `Not finished. ${num(lastMovePass.remaining)} file(s) are still to move, so run another pass.`
                      : 'The last pass reported nothing left to move. That is what finished means here.'}
                  </div>
                  {!!moveFailures?.length && (
                    <ul className="lg-p-0 lg-fs-md lg-text-ink lg-encryption-at-rest__list-4">
                      {moveFailures.map((f, i) => (
                        <li key={`${f.where}-${f.id}-${i}`} className="lg-mb-1">
                          <StatusChip label="Left where it was" tone="bad" /> <b>{f.where}</b> {f.id}: {f.problem}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              <div className="lg-mt-4">
                <DataGrid gridId="storage-columns" columns={storeCols} rows={storeErr ? [] : store.columns} error={storeErr}
                  empty="No file tables were found on this install." />
              </div>
            </>
          )}
        </div>

        {/* ================================================================
            DO THE DATABASE AND THE FILE STORE STILL AGREE?
            The failure external storage creates and the one pg_dump cannot
            see. Findings are drawn with their advice, because a number is
            not something a person can act on.
            ============================================================== */}
        <div className="lg-p-4 lg-mb-4 lg-encryption-at-rest__panel lg-encryption-at-rest__div-i8" style={cssVars({ '--lg-encryption-at-rest-i8-border-color': cssPx((checkMissing || checkMismatch) ? RED_EDGE : checkOrphans ? AMBER_EDGE : BD) })}>
          <div className="lg-group-head lg-encryption-at-rest__block-3">Do the database and the file store still agree?</div>
          <div className="lg-mb-3 lg-fs-md lg-text-muted lg-encryption-at-rest__col">
            With files in the database this cannot go wrong: a row and its bytes are the same write. The moment they
            live in two places they can disagree, and a database backup cannot see it. This is the sweep that looks.
            Every file is checked with a stat or a HEAD, so nothing is downloaded and it is cheap enough to run often.
          </div>

          <div className="lg-flex lg-wrap lg-gap-3 lg-items-center lg-mb-3">
            <button className="lg-btn" disabled={running} onClick={() => { void doCheck(); }}>
              {busy === 'check' ? 'Checking…' : 'Run the check now'}
            </button>
            <span className="lg-fs-md lg-text-muted">Last run {when(recorded?.ranAt)}</span>
          </div>

          <div ref={checkResult} tabIndex={-1} role="status" aria-live="polite" className="lg-encryption-at-rest__block-6">
            {!check && !recorded ? (
              <div className="lg-fs-md lg-text-ink lg-encryption-at-rest__card-6">
                <b>This has never been run on this server.</b>{' '}
                {store?.configured === 'database'
                  ? 'With everything in the database there is nothing that can disagree, so the answer would be "nothing to check". It is worth running once anyway, so that the screen can say so rather than say nothing.'
                  : 'Until it is run, whether the store still holds what the database says it holds is simply unknown. Run it now, and then run it after every restore.'}
              </div>
            ) : (
              <>
                <div className="lg-flex lg-wrap lg-gap-7 lg-mb-3">
                  <Figure label="Files checked" value={`${num(check ? check.rowsChecked : recorded?.rowsChecked)} of ${num(check ? check.rowsExternal : recorded?.rowsExternal)}`} />
                  <Figure label="Recorded here, missing there" value={num(checkMissing)} tone={checkMissing ? 'warn' : 'plain'} />
                  <Figure label="The wrong size" value={num(checkMismatch)} tone={checkMismatch ? 'warn' : 'plain'} />
                  <Figure label="In the store, pointed at by nothing" value={num(checkOrphans)} tone={checkOrphans ? 'warn' : 'plain'} />
                </div>

                {check && !check.reachable && (
                  <div className="lg-mb-3 lg-fs-md lg-text-ink lg-encryption-at-rest__card" role="alert">
                    <StatusChip label="Nothing could be checked" tone="bad" />{' '}
                    <span className="lg-encryption-at-rest__text-2">{check.message}</span>
                    {check.note && <div className="lg-mt-2 lg-text-ink">{check.note}</div>}
                  </div>
                )}

                {(checkMissing > 0 || checkMismatch > 0) && (
                  <div className="lg-mb-3 lg-fs-md lg-text-ink lg-encryption-at-rest__card" role="alert">
                    <div className="lg-fw-700 lg-mb-1 lg-encryption-at-rest__text-2">
                      The database and the file store do not agree, and somebody has to act on this.
                    </div>
                    <div className="lg-text-ink">
                      A row that names a file the store does not have is a document, a certificate or a resident's
                      photograph that no longer opens. Restore the attachment store from the copy that matches this
                      database, and do not delete the rows: for a resident-uploaded photograph the row is the only
                      record it ever existed. RUNBOOK section 7.3 is the procedure.
                    </div>
                  </div>
                )}

                {checkOrphans > 0 && (
                  <div className="lg-mb-3 lg-fs-md lg-text-ink lg-encryption-at-rest__card-3">
                    <div className="lg-fw-700 lg-mb-1 lg-encryption-at-rest__block-7">
                      {num(checkOrphans)} file(s) are sitting in the store with nothing pointing at them.
                    </div>
                    <div className="lg-text-ink">
                      Usually harmless: an interrupted move or upload leaves one behind. <b>Do not delete them on the
                      strength of this list</b> unless you are certain this database is the only one using this store,
                      because running this against a test restore reports the live council's files as orphans. Check the
                      privacy erasure register too: a file an erasure was meant to destroy while the store was
                      unreachable looks exactly like this.
                    </div>
                  </div>
                )}

                {check ? (
                  <div className="lg-fs-md lg-text-ink lg-encryption-at-rest__col">
                    {check.message}{check.note ? ` ${check.note}` : ''}
                  </div>
                ) : recorded?.note ? (
                  <div className="lg-fs-md lg-text-ink lg-encryption-at-rest__col">{recorded.note}</div>
                ) : null}

                {!!findings.length && (
                  <div className="lg-mt-4">
                    {/* No fetch of its own, and no empty state to get wrong: the
                        findings are whatever sweep the screen already holds
                        (the run just made, or the recorded row that came down
                        with the storage load), and the block above only renders
                        this grid when there is at least one. */}
                    <DataGrid gridId="store-findings" columns={findingCols} rows={findings} error={null}
                      empty="Nothing disagreed." />
                  </div>
                )}
              </>
            )}
          </div>
        </div>
            </>
          ) },
        ]} />
      </div>
    </div>
  );
}

/** A labelled figure. The label is always words, so no figure on this screen
 *  depends on its colour to be understood. */
function Figure({ label, value, tone = 'plain' }: { label: string; value: ReactNode; tone?: 'plain' | 'warn' | 'bad' }) {
  return (
    <div>
      <div className="lg-fs-xs lg-text-muted lg-fw-700 lg-uppercase lg-encryption-at-rest__figure-text">{label}</div>
      <div className="lg-fs-xl lg-fw-700 lg-mt-1 lg-encryption-at-rest__div-i9" style={cssVars({ '--lg-encryption-at-rest-i9-color': cssPx(tone === 'warn' ? AMBER_INK : tone === 'bad' ? RED_INK : INK) })}>
        {value ?? 'Not recorded'}
      </div>
    </div>
  );
}
