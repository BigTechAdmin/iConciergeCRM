import React, { createContext, useContext, useEffect, useMemo, useState, useCallback } from 'react';
import { AppState } from 'react-native';
import { setAuthToken, setUnauthorizedHandler } from '../api/client';
import { portal, type PropertyLinkInput } from '../api/portal';
import { AuthResult, MfaChallenge, EmailVerification, PortalAccount } from '../api/types';
import { storeDelete, storeGet, storeSet } from '../util/storage';
import { clearAllDrafts, setDraftOwner } from '../util/draft';

/* ONE CREDENTIAL KEY, AND IT IS A RESIDENT'S.
 *
 * There used to be a second, `lgerp.staff.token`, holding a full
 * platform.app_session for a council officer, persisted in this app's
 * localStorage. It is gone, along with the staff sign-in and the in-app field
 * designer it existed for. See the note on the Account screen: a resident app
 * has no business being able to hold staff authority, and this one could. */
const TOKEN_KEY = 'lgerp.portal.token';

interface AuthState {
  ready: boolean;               // finished restoring any saved session
  token: string | null;
  account: PortalAccount | null;
  modules: Record<string, boolean>;   // resident-app module visibility (missing = on)
  isModuleOn: (key: string) => boolean;
  /** WHERE the council offers a module: on the home screen, in the menu, or
   *  both. Presentation only — a module missing from the home screen is still
   *  fully usable from the menu, from a notification and from a deep link, and
   *  every endpoint behind it still answers. Missing = both. */
  isModuleIn: (key: string, place: 'home' | 'menu') => boolean;
  /** Re-read which modules are on and where. Called when the app comes back to
   *  the foreground and on a pull-to-refresh, so an administrator's change does
   *  not wait for the resident to sign in again. Rate-limited internally. */
  refreshModules: () => Promise<void>;
  /**
   * Whether the signed-in account belongs to an elected member. Decides whether
   * the app offers Councillor Requests at all — presentation only: every
   * councillor endpoint re-checks the same flag server-side, so this hiding is a
   * convenience and never the access control.
   */
  isCouncillor: boolean;
  /**
   * The last sign-out was not the resident's doing — the server ended the
   * session mid-use (expired, or revoked). Sign-in reads this so it can say so.
   */
  sessionExpired: boolean;
  /**
   * Sign in with the pair the resident typed.
   *
   * Resolves to `null` for the overwhelming majority of residents, who have no
   * second factor and are now signed in. For an account that HAS one it
   * resolves to a challenge instead, and the resident is not signed in yet:
   * nothing has been saved, no token exists, and the screen has to ask for the
   * code and call `completeMfa`. Returning the challenge rather than throwing
   * is deliberate — "your password was right, now prove the second thing" is
   * not a failure, and a screen that treats it as one shows an error.
   */
  signIn: (email: string, password: string) => Promise<MfaChallenge | EmailVerification | null>;
  /** Finish a sign-in that needed a code, with the challenge from `signIn` and
   *  either the authenticator's six digits or one recovery code. */
  completeMfa: (challenge: string, code: string) => Promise<void>;
  register: (b: { email: string; password: string; firstName?: string; lastName?: string; mobile?: string; property?: PropertyLinkInput }) => Promise<EmailVerification | null>;
  /** The code from the confirmation email. Resolves to a challenge if the
   *  account also has a second factor, otherwise signs in (crm-2026-11-05c). */
  confirmEmail: (ticket: string, code: string) => Promise<MfaChallenge | null>;
  resendEmail: (ticket: string) => Promise<EmailVerification | null>;
  signOut: () => Promise<void>;
  refreshAccount: () => Promise<void>;
  setAccount: (a: PortalAccount) => void;
}

const AuthCtx = createContext<AuthState | undefined>(undefined);

/**
 * Remember (or forget) a session token.
 *
 * Goes through util/storage, which is the platform's secure store on a phone
 * and `localStorage` in the browser. This used to call SecureStore directly,
 * and SecureStore has no web implementation at all — so in the shipped PWA the
 * write threw, the `catch` swallowed it, and the session was never persisted:
 * every page reload signed the resident out. util/storage explains the
 * trade-off the browser fallback makes.
 */
async function save(key: string, token: string | null) {
  if (token) await storeSet(key, token);
  else await storeDelete(key);
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const [account, setAccount] = useState<PortalAccount | null>(null);
  const [modules, setModules] = useState<Record<string, boolean>>({});
  const [placement, setPlacement] = useState<Record<string, { home: boolean; menu: boolean }>>({});
  // Set when the server ended the session under us, so sign-in can explain
  // itself rather than just appearing.
  const [sessionExpired, setSessionExpired] = useState(false);

  /**
   * The one funnel every session change goes through — signing in, restoring a
   * saved session at launch, signing out, and the server ending a session under
   * the resident.
   *
   * WHICH RESIDENT THE ON-DEVICE DRAFTS BELONG TO is decided here for the same
   * reason the API token is: this is the only place that knows, and a wizard
   * saving a half-finished report to the device must never have to work it out
   * for itself. `customerId` and not `accountId`, because it is the customer a
   * request is lodged against and the id every portal read and write is scoped
   * to on the server — the draft on the device is scoped to exactly the same
   * person as the record it will become. Signed out, it is null, and util/draft
   * then saves nothing at all rather than writing to a bucket the next person
   * to sign in on a shared device would read.
   */
  const applySession = useCallback((tok: string | null, acc: PortalAccount | null) => {
    setAuthToken(tok);
    setToken(tok);
    setAccount(acc);
    setDraftOwner(acc?.customerId ?? null);
  }, []);

  const loadModules = useCallback(async () => {
    try {
      const cfg = await portal.appConfig();
      setModules(cfg.modules || {});
      setPlacement(cfg.placement || {});
    } catch { /* keep defaults (all on, in both places) */ }
  }, []);

  /* ---- AND AGAIN WHEN THE APP COMES BACK ---------------------------------
   *
   * This was read ONCE, at launch and at sign-in, and never again. A resident
   * who has added the app to their home screen — which is the only way a
   * notification reaches them on an iPhone, so it is the configuration the
   * product pushes people towards — does not cold-start it. They foreground it.
   * So an administrator who switched a module on watched it reach nobody until
   * each resident happened to sign in again, which is weeks, and is
   * indistinguishable from the switch not working.
   *
   * A floor on how often, because foregrounding happens many times a day and a
   * request per tab-switch is noise in a council's logs for no benefit. The
   * resident app's menu composition does the same thing beside this one, for
   * the same reason — see navigation/residentNav.tsx.
   */
  const lastModulesAt = React.useRef(0);
  const refreshModules = useCallback(async () => {
    const now = Date.now();
    if (now - lastModulesAt.current < 60_000) return;
    lastModulesAt.current = now;
    await loadModules();
  }, [loadModules]);

  useEffect(() => {
    if (!token) return;
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') void refreshModules(); });
    return () => { try { sub.remove(); } catch { /* older React Native returns void */ } };
  }, [token, refreshModules]);

  // On launch, restore a saved resident token. There is nothing else to restore.
  useEffect(() => {
    (async () => {
      try {
        const saved = await storeGet(TOKEN_KEY);
        if (saved) {
          setAuthToken(saved);
          try {
            const acc = await portal.account();
            applySession(saved, acc);
            loadModules();
          } catch {
            await save(TOKEN_KEY, null);
            applySession(null, null);
          }
        }
      } catch {
        // ignore
      } finally {
        setReady(true);
      }
    })();
  }, [applySession, loadModules]);

  /** The one place a successful sign-in becomes a session, whichever half of a
   *  two-step sign-in it arrived from. */
  const adopt = useCallback(async (res: AuthResult) => {
    await save(TOKEN_KEY, res.token);
    setSessionExpired(false);
    applySession(res.token, res.account);
    loadModules();
  }, [applySession, loadModules]);

  const signIn = useCallback(async (email: string, password: string) => {
    const res = await portal.login({ email: email.trim(), password });
    /* A CHALLENGE IS NOT A SESSION, and this is the line that has to keep
       saying so. It carries no token, nothing is saved, and the app stays
       signed out until the second factor comes back right. */
    if ((res as MfaChallenge)?.mfaRequired) return res as MfaChallenge;
    /* Nor is a request to confirm the email address (crm-2026-11-05c). */
    if ((res as any)?.verificationRequired) return res as unknown as EmailVerification;
    await adopt(res as AuthResult);
    return null;
  }, [adopt]);

  const confirmEmail = useCallback(async (ticket: string, code: string) => {
    const res: any = await portal.registerVerify({ ticket, code: String(code ?? '').replace(/\s/g, '') });
    if (res?.mfaRequired) return res as MfaChallenge;
    await adopt(res as AuthResult);
    return null;
  }, [adopt]);

  const resendEmail = useCallback(async (ticket: string) => {
    const res: any = await portal.registerResend({ ticket });
    return res?.verificationRequired ? (res as EmailVerification) : null;
  }, []);

  const completeMfa = useCallback(async (challenge: string, code: string) => {
    const res = await portal.loginMfa({ challenge, code: String(code ?? '').trim() });
    await adopt(res);
  }, [adopt]);

  const register = useCallback(async (b: { email: string; password: string; firstName?: string; lastName?: string; mobile?: string; property?: PropertyLinkInput }) => {
    const res: any = await portal.register({ ...b, email: b.email.trim() });
    if (res?.verificationRequired) return res as EmailVerification;
    await save(TOKEN_KEY, res.token);
    applySession(res.token, res.account);
    loadModules();
    return null;
  }, [applySession, loadModules]);

  const signOut = useCallback(async () => {
    try { await portal.logout(); } catch { /* best effort */ }
    /* The drafts on this device go with the session, and they go BEFORE
     * `applySession(null, null)` clears the owner — with no owner there is no
     * key to delete them by, so clearing in the other order would leave them on
     * the device for ever.
     *
     * Why sign-out and not session expiry: a draft is keyed to the resident who
     * wrote it, so another person signing in cannot read one either way. What
     * sign-out means, and expiry does not, is "I have finished with this
     * device" — the library terminal, the shared tablet — and that is the
     * moment to leave nothing behind. An expired session is the same person
     * about to sign in again, and throwing away the report they photographed
     * would be the app losing their work for them. */
    await clearAllDrafts();
    await save(TOKEN_KEY, null);
    setSessionExpired(false);
    applySession(null, null);
  }, [applySession]);

  /**
   * The session ended while the resident was using the app — expired, or
   * revoked by staff. The API client calls this the first time the server says
   * 401 (see api/client.ts).
   *
   * There is no attempt to log out on the server: the token the logout endpoint
   * would need is precisely the one that has stopped working. We forget the
   * saved session, which drops the app back to sign-in (RootNavigator switches
   * on `token`), and raise a flag so the sign-in screen can say WHY the
   * resident is suddenly looking at it — landing there with no explanation
   * reads as the app having thrown their work away.
   */
  const endExpiredSession = useCallback(async () => {
    await save(TOKEN_KEY, null);
    setSessionExpired(true);
    applySession(null, null);
  }, [applySession]);

  useEffect(() => {
    setUnauthorizedHandler(() => { endExpiredSession(); });
  }, [endExpiredSession]);

  const refreshAccount = useCallback(async () => {
    const acc = await portal.account();
    setAccount(acc);
  }, []);



  const isModuleOn = useCallback((key: string) => modules[key] !== false, [modules]);
  /* Presentation only, and defaulting to BOTH on purpose: a council upgrading
     into this feature has an empty map, and the wrong way round would be an
     empty home screen on the morning after an upgrade. */
  const isModuleIn = useCallback((key: string, place: 'home' | 'menu') => {
    const p = placement[key];
    if (!p || typeof p !== 'object') return true;
    return p[place] !== false;
  }, [placement]);
  // Comes from the councillor's CUSTOMER record, which only staff can change.
  const isCouncillor = !!account?.isCouncillor;

  const value = useMemo<AuthState>(() => ({
    ready, token, account, modules, isModuleOn, isModuleIn, refreshModules, isCouncillor, sessionExpired, signIn, completeMfa, register, confirmEmail, resendEmail, signOut, refreshAccount, setAccount,
  }), [ready, token, account, modules, isModuleOn, isModuleIn, refreshModules, isCouncillor, sessionExpired, signIn, completeMfa, register, confirmEmail, resendEmail, signOut, refreshAccount]);

  return <AuthCtx.Provider value={value}>{children}</AuthCtx.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthCtx);
  if (!ctx) throw new Error('useAuth must be used within <AuthProvider>');
  return ctx;
}
