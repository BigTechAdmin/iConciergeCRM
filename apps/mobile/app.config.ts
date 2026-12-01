import { ExpoConfig, ConfigContext } from 'expo/config';

/**
 * Expo app config — ONE APP PER COUNCIL.
 *
 * Nothing council-specific is written in this file any more, and nothing should
 * ever be added to it. Every value the stores and the phone see — the name, the
 * slug, the bundle identifier, the Android package, the URL scheme, the colour,
 * the icon, the splash and the API address — comes out of ONE JSON file per
 * council in `councils/`. Which council is selected by a single environment
 * variable:
 *
 *   LGERP_COUNCIL_APP=ARMIDALE npx expo ...      cuts Armidale's app
 *   (unset)                                       the product's default build
 *
 * `councils/resolve.cjs` is where the reasoning lives — including the part that
 * matters most, which is what happens when a council changes their domain and a
 * baked API address goes stale. Read that file before changing this one.
 *
 * ---- THE OTHER FOUR VARIABLES STILL WORK ------------------------------------
 * LGERP_API_URL, LGERP_COUNCIL, LGERP_BRAND_COLOUR and LGERP_COUNCIL_NAME
 * override the manifest, because the launchers, the PowerShell and the developer
 * documentation all set them and because pointing a development build at a
 * laptop is exactly what they are for. `councils/build.cjs` REFUSES to prepare a
 * store build while any of them is set, so an override cannot follow a binary
 * into the App Store.
 *
 * On the web build — which is what every council actually runs — all of this is
 * still the LAST resort: the static server injects the real values at run time
 * out of brand.json and the API, so a council can change their colour without a
 * toolchain (see serve.cjs and src/apiBase.ts). It matters here because an .ipa
 * has no static server, and a store binary has nowhere else to read them from.
 *
 * ---- WHY THE PWA EXPORT IS UNAFFECTED ---------------------------------------
 * `expo export --platform web` runs with no council selected, resolves the DEMO
 * manifest, and produces byte-for-byte what it produced before this file was
 * rewritten. That is not a hope: db/nativeapptest.js asserts the resolved DEMO
 * config field by field, including the exact contents of `extra`, which is the
 * only part of this config that is compiled into the bundle.
 */
// eslint-disable-next-line @typescript-eslint/no-var-requires
const councils = require('./councils/resolve.cjs');

export default ({ config }: ConfigContext): ExpoConfig => {
  const code = councils.selectedCode(process.env);
  try {
    return { ...config, ...councils.expoConfig(code, process.env) } as ExpoConfig;
  } catch (e) {
    // Expo prints a config error without much context and then exits. Say which
    // council was being resolved and what is wrong with it, on its own line,
    // before letting it through.
    console.error(`\n[LGERP] Could not build the Expo config for council "${code}":\n\n${(e as Error).message}\n`);
    throw e;
  }
};
