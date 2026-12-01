import React from 'react';
/* The shared stylesheet (LGERP Styling Migration Spec, S1 and S2), imported
   once, here, so it is in the page before the first screen paints. Order
   matters: tokens first, then the rules that use them. The @font-face rules
   stay in index.html so font loading is unchanged. */
import './styles/tokens.css';
import './styles/base.css';
import './styles/components.css';
import './styles/states.css';
import './styles/forms55.css';
import './styles/design61.css';
import './styles/utilities.css';
import './styles/reflow.generated.css';
import './styles/print.css';
import { installSelectSearch } from './selectSearch';
installSelectSearch();
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { startLabelAssociation, startTitleSync } from './a11y';
import { applyBranding, confirmBrandWithServer, councilIdentity } from './branding';
import { api, apiBaseUrl, councilCode, restoreSession } from './api';
import { startTranslation } from './i18n';
import { applyCachedTheme, refreshTheme } from './theme';
import { installUnsavedGuard } from './unsavedGuard';

// The council's colour, name and tab icon, BEFORE anything renders.
//
// This is the first statement on purpose. `<body>` is one empty <div id="root">,
// so nothing brand-coloured exists in the document until the line below mounts
// React — which means there is no window in which the shipped teal could be
// painted and then replaced. index.html's :root block is the floor underneath
// this, for the moment before the bundle runs and for a browser with scripting
// off. See branding.tsx for why the derivation happens here and not in
// serve.cjs's /lgerp-config.js.
applyBranding();
// The person's language (22): watches the page and shows it translated.
startTranslation({ base: apiBaseUrl, council: councilCode });
// The council's theme (Administration, Council Identity, Appearance): the last
// one this browser saw, before anything paints, then the live one. See theme.ts.
applyCachedTheme();
void refreshTheme({ immediately: true });
// Build 34 (item 23): the browser asks before leaving a page with unsaved entries.
installUnsavedGuard();

/* Build 56 (SEC-03): a session kept in the HttpOnly cookie is fetched back
   before the first paint, so the app opens signed in rather than flashing the
   sign-in page. A slow or absent API gives up after three seconds. */
const mount = () => ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
void Promise.race([restoreSession(), new Promise((r) => setTimeout(r, 3000))]).finally(mount);

// Tie every <label> to the control it labels. The app writes labels as siblings
// of their inputs (the shape every form and every shared field wrapper uses), so
// without this a screen reader announces most of the ~1,200 fields in the staff
// app as unlabelled. See a11y.ts for the rule and why it is applied here.
startLabelAssociation();

// Keep <title> describing the screen that is actually open. It is a single-page
// app, so without this the tab, the history entry and the first thing a screen
// reader announces after every navigation all said "LGERP — Property", on all
// 273 screens. See a11y.ts (WCAG 2.4.2).
//
// The prefix is the COUNCIL's name, not the product's: a staff member with tabs
// open for three systems is reading the tab strip to find theirs, and "LGERP"
// is a word nobody outside the supplier uses. It falls back to the product name
// when a council has not set one.
startTitleSync(() => councilIdentity().name);

// The council's colour, confirmed with its own API once the app is up, and again
// whenever the window comes back to the front, so a colour changed in the Brand
// screen (here or on another machine) reaches every open staff window.
// The name and the logo come back in the same answer, which is what brands a
// copy hosted without serve.cjs (see branding.tsx).
confirmBrandWithServer(api.councilBrand, apiBaseUrl());
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { confirmBrandWithServer(api.councilBrand, apiBaseUrl()); void refreshTheme(); } });

// Register the service worker so the app shell loads offline. Best-effort: if the
// browser doesn't support it (or blocks it), the app still works online.
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => { /* offline shell unavailable; online use unaffected */ });
  });
}
