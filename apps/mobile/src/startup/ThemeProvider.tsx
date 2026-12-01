import React from 'react';
import { AppState, Platform, View } from 'react-native';
import Constants from 'expo-constants';
import { ThemeContext, loadCachedResidentTheme, onThemeChange, refreshResidentTheme, themeGeneration } from '../theme';
import { API_URL, COUNCIL_CODE } from '../config';
import { storeGet, storeSet } from '../util/storage';

/* =============================================================================
 * THE COUNCIL THEME, ON START-UP AND AFTER (Styling Migration R2).
 *
 *   1. The last theme this device received is read before the first screen
 *      (on the web build it is already applied by the time this runs; on a
 *      phone storage is asynchronous, so the splash stays up until it is read).
 *      Nothing flashes from the defaults to the council's colours.
 *   2. The live theme is fetched in the background, again whenever the app
 *      comes back to the front, and applied at the next screen change.
 *   3. With no network and nothing cached, the defaults the app shipped with.
 *   4. A theme the app cannot read is refused whole; the last good one stays
 *      and the refusal is reported to the server's log.
 * ===========================================================================*/
/* A phone keeps the theme in its secure store, and some phones refuse a value
   over 2,048 bytes there. A council that changes many settings could pass
   that, so the cached theme is kept in pieces well under the limit. */
const PIECE = 1800;
async function themeSet(key: string, value: string): Promise<void> {
  const n = Math.max(1, Math.ceil(value.length / PIECE));
  for (let i = 0; i < n; i++) await storeSet(`${key}.${i}`, value.slice(i * PIECE, (i + 1) * PIECE));
  await storeSet(`${key}.n`, String(n));
}
async function themeGet(key: string): Promise<string | null> {
  const n = Number(await storeGet(`${key}.n`));
  if (!n) return storeGet(key);              // a cache written by an earlier build
  let out = '';
  for (let i = 0; i < n; i++) { const part = await storeGet(`${key}.${i}`); if (part == null) return null; out += part; }
  return out;
}

const APP_VERSION = String((Constants as any)?.expoConfig?.version || (Constants as any)?.manifest?.version || '0.1.0');

const SPLASH = { flex: 1 };

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = React.useState(Platform.OS === 'web');
  const [gen, setGen] = React.useState(themeGeneration());
  React.useEffect(() => onThemeChange(setGen), []);
  React.useEffect(() => {
    let live = true;
    const go = () => refreshResidentTheme({ apiUrl: API_URL, council: COUNCIL_CODE, appVersion: APP_VERSION, storeSet: themeSet });
    (async () => {
      if (Platform.OS !== 'web') await loadCachedResidentTheme(themeGet);
      if (live) setReady(true);
      void go();
    })();
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') void go(); });
    return () => { live = false; sub.remove(); };
  }, []);
  if (!ready) return <View style={SPLASH} />;
  return <ThemeContext.Provider value={gen}>{children}</ThemeContext.Provider>;
}
