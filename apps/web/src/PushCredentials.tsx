import { ReactNode, useEffect, useRef, useState } from 'react';
import { Lead } from './ScreenTabs';
import { nativePush, type NativePushPatch, type NativeTransportStatus } from './api';
import { BD, fmtDateTime, useFlash, StatusChip, type StatusTone, cssVars, cssPx } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { useConfirm } from './Dialog';
import './styles/screens/batch6.css';

/* =============================================================================
 * Notifications → Push Credentials (Apple and Google).
 *
 * WHAT THIS SCREEN IS FOR, IN ONE SENTENCE: the council's Apple and Google push
 * credentials are what turn a notice into something that appears on a resident's
 * lock screen, and without this screen there is nowhere in the product to put
 * them, so a council delivered an offline zip cannot switch native push on at
 * all.
 *
 * FOUR THINGS THE SHAPE OF THIS SCREEN IS TRYING TO SAY
 * -----------------------------------------------------------------------------
 * 1. THE KEY NEVER COMES BACK OUT, AND THE FORM ADMITS IT. The box for the key
 *    is always empty, on every load, even when one is stored. The mail settings
 *    used to return the council's mailbox password to every staff member who
 *    opened them, hidden by an input type of password from the person at the
 *    desk and from nobody else, since the value was in the network tab and in
 *    every proxy log on the way. An Apple .p8 is worse: it is the ability to put
 *    a notification on the lock screen of every resident of the area.
 *
 * 2. BLANK MEANS LEAVE IT ALONE, SO REMOVING ONE IS ITS OWN DELIBERATE ACT. A
 *    form that cannot read a key back must not be able to wipe one by being
 *    saved with an empty box, which is what an administrator correcting a typo
 *    in the bundle identifier would otherwise do.
 *
 * 3. UNAVAILABLE IS AN ANSWER, NOT A FAILURE, AND IT IS WRITTEN OUT. Not
 *    migrated, not finished, switched off, and a stored key this server can no
 *    longer decrypt are four different sentences with four different fixes. The
 *    screen prints the one the server gave rather than showing a switch that
 *    would do nothing.
 *
 * 4. THE COUNCIL IS NOT BROKEN WITHOUT THIS. A council that configures neither
 *    transport keeps working exactly as it does today, because the send path
 *    will not return a target it cannot reach. So the empty state argues the
 *    case for switching it on instead of reading as a fault.
 *
 * CHROME: ScreenTitleBar + moduleHeader. Colour comes from the brand tokens in
 * ui.ts, never a hex, with amber and red as warning colours exactly as
 * RecordsExport and EdrmsDropFolder use them.
 * ===========================================================================*/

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
const when = (v: string | null | undefined) => (v ? fmtDateTime(v) : 'Never');
const num = (v: number | null | undefined) => Number(v ?? 0).toLocaleString();

const TRANSPORT = {
  apns: {
    name: 'Apple (iPhone and iPad)',
    console: 'Apple Developer',
    credential: 'the .p8 key file Apple gave you when you created the key',
  },
  fcm: {
    name: 'Google (Android)',
    console: 'Firebase',
    credential: 'the value of "private_key" out of the service-account JSON file Firebase downloaded',
  },
} as const;

/**
 * Is there a row to write to at all?
 *
 * The API answers `available: false` with a sentence for four different states,
 * and three of them are fixable from this form. The fourth is not: a council
 * whose database has not run migration 0211 has no row, so a save would update
 * nothing and report success. There is no flag in the response that separates
 * it, so it is recognised by the one phrase the service uses for it. If that
 * sentence changes, this degrades to showing the form, which the API would then
 * refuse honestly rather than silently.
 */
const notMigrated = (t: NativeTransportStatus) => !!t.reason && /not been migrated/i.test(t.reason);

export function PushCredentials({ canEdit = false }: { canEdit?: boolean }) {
  const [rows, setRows] = useState<NativeTransportStatus[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  /* The confirmation is the shared one now: one duration for the whole product,
     and the hook clears it on unmount, which is what this screen's own
     `flashTimer` ref was doing by hand. Its 9 seconds was the longest of the
     nine different lengths of time the product showed the same kind of
     sentence for. */
  const { setFlash, flashRegion } = useFlash('lg-mb-3');

  const flash = (m: string) => { setErr(null); setFlash(m); };
  const fail = (e: unknown) => setErr((e as { message?: string })?.message || String(e));

  useEffect(() => {
    nativePush.settings().then((r) => setRows(r.transports)).catch(fail);
  }, []);

  const anyAvailable = (rows ?? []).some((t) => t.available);
  const anyConfigured = (rows ?? []).some((t) => t.hasCredential);

  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Administration', 'Push Credentials')} />
      <div className="lg-p-5">
        {flashRegion}
        {err && <div className="lg-err" role="alert">{err}</div>}

        <div className="lg-mb-4 lg-fs-md lg-text-muted lg-push-credentials__col">
          <b>These are the credentials that let a notice reach a phone that is in somebody's pocket.</b> Everything
          else the council sends (in the app, by email, by text) works without them. Native push is the one channel
          that needs an account with Apple and with Google, and this is where the council's own keys for those two
          accounts are stored. A council that configures neither keeps working exactly as it does today: the send path
          simply never offers a target it cannot reach, so nothing fails and nobody is left waiting on a notice that
          was never sent.
        </div>

        <div className="lg-mb-4 lg-fs-md lg-text-ink lg-push-credentials__card">
          <b>A key is never shown back to this screen.</b> The boxes below are empty on every load, whether or not a key
          is stored, and saving with one empty leaves the stored key exactly as it is. That is deliberate: a screen that
          could read a key back would put it in the browser, in the network tab and in every proxy log between here and
          the server, which is how the council's mailbox password used to leak to everybody who opened the mail
          settings. To take a key away, use the button that says so.
        </div>

        {!rows ? (
          <div className="lg-text-muted lg-p-4 lg-mb-4 lg-push-credentials__card-2">Asking the server what is configured.</div>
        ) : (
          <>
            {!anyConfigured && (
              /* THE EMPTY STATE CARRIES THE ARGUMENT. Neither transport set up is
                 a normal, working state, not a fault, so it is explained rather
                 than drawn as a row of red. */
              <div className="lg-p-4 lg-mb-4 lg-push-credentials__card-3">
                <div className="lg-group-head lg-push-credentials__block">Nothing is configured yet, and nothing is broken</div>
                <Lead tone="plain" className="lg-push-credentials__lead-i1">
                  Residents who have the app still get every notice inside it, and every notice the council sends by
                  email or text still goes. What they do not get is the notification on the lock screen, which is the
                  difference between a resident finding out about a burst main when they next open the app and finding
                  out about it now. Setting it up needs two things the council obtains itself: a key from the Apple
                  Developer account that publishes the app, and a service-account key from the Firebase project behind
                  the Android build. Both are pasted in below, once, and never come back out.
                </Lead>
              </div>
            )}

            {rows.map((t) => (
              <TransportCard key={t.transport} t={t} canEdit={canEdit}
                onChanged={(next, words) => { setRows(next); flash(words); }}
                onError={fail} />
            ))}

            <div className="lg-mt-1 lg-fs-md lg-text-muted lg-push-credentials__col">
              {anyAvailable
                ? 'A transport marked as working means this server holds a key it can read and use. Whether Apple or Google then accept a particular message is a separate question, and the last error on each card is where their answer appears.'
                : 'While neither transport is working, the resident app simply does not offer the switch for lock-screen notifications, so nobody is asked to turn on something that could not reach them.'}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// =============================================================================
//  One transport
// =============================================================================

function TransportCard({ t, canEdit, onChanged, onError }: {
  t: NativeTransportStatus;
  canEdit: boolean;
  onChanged: (next: NativeTransportStatus[], words: string) => void;
  onError: (e: unknown) => void;
}) {
  const meta = TRANSPORT[t.transport];
  const dead = notMigrated(t);

  /* The identifying half is editable text. The credential is a separate piece of
   * state that starts empty, is never seeded from the server, and is cleared
   * again the moment a save succeeds. */
  const [keyId, setKeyId] = useState(t.apnsKeyId ?? '');
  const [teamId, setTeamId] = useState(t.apnsTeamId ?? '');
  const [topic, setTopic] = useState(t.apnsTopic ?? '');
  const [environment, setEnvironment] = useState<'sandbox' | 'production'>(t.apnsEnvironment === 'sandbox' ? 'sandbox' : 'production');
  const [projectId, setProjectId] = useState(t.fcmProjectId ?? '');
  const [clientEmail, setClientEmail] = useState(t.fcmClientEmail ?? '');
  const [tokenUri, setTokenUri] = useState(t.fcmTokenUri ?? '');
  const [credential, setCredential] = useState('');
  const [busy, setBusy] = useState<'' | 'save' | 'clear' | 'toggle'>('');
  const { ask, node: confirmNode } = useConfirm();

  const statusRegion = useRef<HTMLDivElement | null>(null);

  const send = async (patch: NativePushPatch, words: string, kind: 'save' | 'toggle') => {
    setBusy(kind);
    try {
      const r = await nativePush.save(t.transport, patch);
      setCredential('');
      onChanged(r.transports, words);
      statusRegion.current?.focus();
    } catch (e) { onError(e); }
    finally { setBusy(''); }
  };

  const doSave = () => {
    const patch: NativePushPatch = t.transport === 'apns'
      ? { keyId: keyId.trim(), teamId: teamId.trim(), topic: topic.trim(), environment }
      : { projectId: projectId.trim(), clientEmail: clientEmail.trim(), tokenUri: tokenUri.trim() };
    // Blank means leave it alone, so the key is only ever sent when there is a
    // new one to send.
    if (credential.trim()) patch.credential = credential;
    void send(patch, credential.trim()
      ? `${meta.name}: the settings and the new key were saved.`
      : `${meta.name}: the settings were saved. The stored key was left as it was.`, 'save');
  };

  const doToggle = (on: boolean) => {
    void send({ isActive: on }, on
      ? `${meta.name} push is switched on for this council.`
      : `${meta.name} push is switched off. The key is still stored; nothing was deleted.`, 'toggle');
  };

  const doClear = async () => {
    if (await ask({
      title: `Remove the stored ${meta.name} key?`,
      consequence: `The key is deleted from this server, so ${meta.name} push stops sending to the ${num(t.devices)} registered device${t.devices === 1 ? '' : 's'}. `
        + 'It cannot be shown again and it cannot be undone from here, so you would have to paste the key in again from your own copy of the file. '
        + 'Nothing else about the council changes: residents keep getting notices in the app, by email and by text.',
      confirmLabel: 'Remove the key',
      danger: true,
    }) === null) return;
    setBusy('clear');
    try {
      const r = await nativePush.clearCredential(t.transport);
      setCredential('');
      onChanged(r.transports, `${meta.name}: the stored key was removed.`);
      statusRegion.current?.focus();
    } catch (e) { onError(e); }
    finally { setBusy(''); }
  };

  const running = busy !== '';
  const tone = t.available ? 'brand' : t.hasCredential ? 'bad' : 'warn';
  const edge = t.available ? BD : t.hasCredential ? RED_EDGE : AMBER_EDGE;

  return (
    <div className="lg-p-4 lg-mb-4 lg-push-credentials__transport-card-panel lg-push-credentials__div-i2" style={cssVars({ '--lg-push-credentials-i2-border-color': cssPx(edge) })}>
      {confirmNode}
      <fieldset className="lg-m-0 lg-p-0 lg-push-credentials__transport-card-fieldset" disabled={!canEdit || dead || running}>
        <legend className="lg-group-head lg-p-0 lg-push-credentials__block">{meta.name}</legend>

        {/* ---- What the server says, in its own words -------------------- */}
        <div ref={statusRegion} tabIndex={-1} role="status" aria-live="polite" className="lg-mb-3 lg-push-credentials__transport-card-block">
          <div className="lg-fs-lg lg-fw-700 lg-text-ink lg-push-credentials__transport-card-text">
            <StatusChip label={t.available ? 'Working' : 'Not sending'} tone={toneOf(tone)} />{' '}
            {t.available
              ? 'This server holds a key it can read, and this transport is switched on.'
              : (t.reason ?? 'Not configured.')}
          </div>
          <div className="lg-flex lg-wrap lg-gap-7 lg-mt-3">
            <Figure label="Key stored" value={t.hasCredential ? 'Yes' : 'No'} />
            <Figure label="Switched on" value={t.isActive ? 'Yes' : 'No'} tone={t.isActive ? 'plain' : 'warn'} />
            <Figure label="Devices registered" value={num(t.devices)} />
            <Figure label="Last successful send" value={when(t.lastOkAt)} />
          </div>
          {t.lastError && (
            <div className="lg-mt-3 lg-fs-md lg-text-ink lg-push-credentials__transport-card-card" role="alert">
              <StatusChip label={<>{meta.console} last refused a message</>} tone="bad" />{' '}
              <span className="lg-fw-700 lg-push-credentials__transport-card-text-2">{t.lastError}</span>
              <div className="lg-mt-1 lg-text-muted">Recorded {when(t.lastErrorAt)}. This is what their service said, not our wording.</div>
            </div>
          )}
        </div>

        {/* ---- The one state where a switch would be a lie --------------- */}
        {dead ? (
          <div className="lg-fs-md lg-text-ink lg-push-credentials__transport-card-card-2">
            <b>There is nothing on this screen that would work for this council yet.</b> Native push has no storage in
            this database, so there is no row to save a key into and a form here would accept one and keep nothing.
            Your administrator applies the outstanding database updates (migration 0211) and restarts the API, and this
            card becomes editable. Nothing else about notifications is affected in the meantime.
          </div>
        ) : (
          <>
            {/* ---- On or off ------------------------------------------- */}
            <label className="lg-fs-md lg-inline-flex lg-items-start lg-gap-2 lg-mb-4 lg-push-credentials__transport-card-label">
              <input type="checkbox" checked={t.isActive}
                onChange={(e) => doToggle(e.target.checked)} />
              <span>
                Send lock-screen notifications through {meta.console}
                <br />
                <span className="lg-hint">
                  Switching this off stops this transport without deleting anything. The key stays stored and the
                  council can switch it back on without going back to {meta.console}.
                </span>
              </span>
            </label>

            {/* ---- The identifying half ---------------------------------- */}
            <div className="lg-flex lg-wrap lg-gap-5 lg-mb-1">
              {t.transport === 'apns' ? (
                <>
                  <Field id="apns-key" label="Key ID" hint="Printed beside the key in your Apple Developer account. Ten characters."
                    value={keyId} onChange={setKeyId} />
                  <Field id="apns-team" label="Team ID" hint="Your Apple Developer team, from the top right of the same page."
                    value={teamId} onChange={setTeamId} />
                  <Field id="apns-topic" label="Bundle identifier" hint="The app's own identifier, exactly as it is published. Apple calls this the apns-topic."
                    value={topic} onChange={setTopic} wide />
                  <div className="lg-push-credentials__div-i3">
                    <label htmlFor="apns-env" className="lg-fs-md lg-text-ink lg-fw-700 lg-block lg-mb-1">
                      Which Apple service
                    </label>
                    <select id="apns-env" className="lg-input lg-mb-1" value={environment} onChange={(e) => setEnvironment(e.target.value === 'sandbox' ? 'sandbox' : 'production')}>
                      <option value="production">Production, for the app residents install</option>
                      <option value="sandbox">Sandbox, for builds installed from Xcode</option>
                    </select>
                    <div className="lg-hint">
                      These are two separate services holding two separate sets of device tokens. A token from one is
                      refused by the other as though the phone had been thrown away, so choosing the wrong one looks
                      exactly like every resident uninstalling the app at once.
                    </div>
                  </div>
                </>
              ) : (
                <>
                  <Field id="fcm-project" label="Firebase project ID" hint="From the Firebase console, on the project's settings page."
                    value={projectId} onChange={setProjectId} />
                  <Field id="fcm-email" label="Service-account address" hint='The "client_email" out of the JSON file Firebase downloaded.'
                    value={clientEmail} onChange={setClientEmail} wide />
                  <Field id="fcm-token" label="Google token address" hint="Leave empty unless Google has told you otherwise. It must be an https address: it is what this server sends the signed request to."
                    value={tokenUri} onChange={setTokenUri} wide />
                </>
              )}
            </div>

            {/* ---- The key --------------------------------------------- */}
            <div className="lg-mt-3 lg-p-4 lg-push-credentials__transport-card-box">
              <label htmlFor={`cred-${t.transport}`} className="lg-fs-md lg-text-ink lg-fw-700 lg-block lg-mb-1">
                {t.hasCredential ? 'Replace the stored key' : 'The key'}
              </label>
              <div className="lg-mb-2 lg-fs-md lg-text-muted lg-push-credentials__col">
                Paste {meta.credential}, including the line that begins <code>-----BEGIN</code>.{' '}
                {t.hasCredential
                  ? <b>A key is already stored. Leave this empty and the stored key is kept exactly as it is.</b>
                  : 'Nothing is stored yet, so this transport cannot send until one is pasted here.'}
              </div>
              <textarea id={`cred-${t.transport}`}
                className="lg-input lg-mb-2 lg-push-credentials__transport-card-textarea"
                value={credential} spellCheck={false} autoComplete="off"
                placeholder={t.hasCredential ? 'Leave empty to keep the key that is already stored' : '-----BEGIN PRIVATE KEY-----'}
                aria-describedby={`cred-note-${t.transport}`}
                onChange={(e) => setCredential(e.target.value)} />
              <div id={`cred-note-${t.transport}`} className="lg-hint">
                This box is empty every time the screen is opened, because the stored key is never sent to a browser.
                An empty box is not an instruction to delete anything.
              </div>
            </div>

            <div className="lg-flex lg-gap-3 lg-wrap lg-items-center lg-mt-4">
              <button type="button" className="lg-btn" onClick={doSave}>
                {busy === 'save' ? 'Saving…' : 'Save these settings'}
              </button>
              {t.hasCredential && (
                <button type="button" className="lg-btn--ghost" onClick={() => { void doClear(); }}>
                  {busy === 'clear' ? 'Removing…' : 'Remove the stored key'}
                </button>
              )}
              {!canEdit && (
                <span className="lg-fs-md lg-text-muted">
                  You can see how this is configured but not change it. Changing it needs the notifications editing
                  permission.
                </span>
              )}
            </div>
          </>
        )}
      </fieldset>

      {/* Outside the fieldset so it is still read when everything is disabled. */}
      {!t.available && t.hasCredential && !dead && (
        <div className="lg-mt-4 lg-fs-md lg-text-ink lg-push-credentials__transport-card-card">
          <b className="lg-push-credentials__transport-card-text-2">A key is stored and this server cannot use it.</b> That is usually a restored
          backup on a new machine: the database came across and the keyring file did not, so the key is there as
          ciphertext and nothing can open it. Restore the keyring file, or paste the key in again from your own copy of
          the file. Administration, then Encryption and Attachment Storage, says which of the council's stored
          credentials are in the same state.
        </div>
      )}
    </div>
  );
}

// =============================================================================
//  Small parts
// =============================================================================

function Field({ id, label, hint, value, onChange, wide = false }: {
  id: string; label: string; hint: string; value: string; onChange: (v: string) => void; wide?: boolean;
}) {
  return (
    <div className={`${(wide) ? 'lg-push-credentials__div-i4--v1a' : 'lg-push-credentials__div-i4--v1b'}`}>
      <label htmlFor={id} className="lg-fs-md lg-text-ink lg-fw-700 lg-block lg-mb-1">{label}</label>
      <input id={id} className="lg-input lg-mb-1" value={value} autoComplete="off" spellCheck={false} aria-describedby={`${id}-hint`} onChange={(e) => onChange(e.target.value)} />
      <div id={`${id}-hint`} className="lg-hint">{hint}</div>
    </div>
  );
}

function Figure({ label, value, tone = 'plain' }: { label: string; value: ReactNode; tone?: 'plain' | 'warn' }) {
  return (
    <div>
      <div className="lg-fs-xs lg-text-muted lg-fw-700 lg-uppercase lg-push-credentials__figure-text">{label}</div>
      <div className={`lg-fs-xl lg-fw-700 lg-mt-1 ${(tone === 'warn') ? 'lg-push-credentials__div-i5--v1a' : 'lg-push-credentials__div-i5--v1b'}`}>{value ?? 'Not recorded'}</div>
    </div>
  );
}
