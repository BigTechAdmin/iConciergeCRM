import { useEffect, useState } from 'react';
import { Lead } from './ScreenTabs';
import { api, ResidentAppReach } from './api';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import './styles/screens/batch6.css';

/**
 * Resident App — how far the app has actually reached.
 *
 * THE MODULE SWITCHES USED TO LIVE HERE, as a hand-written list of thirteen
 * keys that had to match a list in the resident app's Home screen and another
 * in its drawer, policed by a test suite whose whole job was to catch somebody
 * adding a key to two of the three. They now live on Administration → Modules,
 * beside the staff ones, drawn from a catalogue the API serves, because the
 * question a council actually asks is "what do we run", not "what do we run in
 * the app" — and because switching a module off for residents while leaving it
 * on for staff, or the other way round, is a decision best made looking at both
 * columns at once.
 *
 * What is left here is the one thing that is genuinely about the app and
 * nothing else: whether residents have installed it, which on an iPhone is the
 * difference between a notification arriving and not.
 */
export function ResidentAppSettings({ onOpenModules }: { onOpenModules?: () => void } = {}) {
  const [reach, setReach] = useState<ResidentAppReach | null>(null);

  useEffect(() => {
    // Its own failure, swallowed: the panel says nothing yet rather than the
    // screen refusing to draw because a counter did not answer.
    api.residentAppReach().then(setReach).catch(() => { /* the panel says nothing yet */ });
  }, []);

  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Administration', 'Resident App')} />
      <div className="lg-fs-md lg-resident-app-settings__card">
        How far the residents’ app has reached. To choose which parts of it residents are offered, go to Administration, Modules.
      </div>

      <div className="lg-p-4 lg-resident-app-settings__col">
        {/* A POINTER, NOT A SECOND SET OF SWITCHES. The switches moved; somebody
            who knows this screen will come here looking for them, and a screen
            that has quietly lost a feature with no word about where it went is
            how a working product starts feeling broken. */}
        <div className="lg-mb-4 lg-resident-app-settings__card-2">
          <div className="lg-fw-700 lg-text-brand lg-mb-1">Looking for the app’s module switches?</div>
          <div className="lg-fs-md lg-text-muted">
            They are on Administration, Modules, beside the staff ones, so a module can be switched on for the
            counter and off for residents, or off everywhere, from one screen that says what each choice costs.
          </div>
          {onOpenModules && (
            <button type="button" className="lg-btn--ghost lg-mt-3" onClick={onOpenModules}>Open Modules</button>
          )}
        </div>

        <ReachPanel reach={reach} />
      </div>
    </div>
  );
}

const PLATFORM_LABEL: Record<string, string> = { ios: 'iPhone and iPad', android: 'Android', other: 'Desktop and other' };

/**
 * Installed versus opened in a browser tab, over the last 90 days.
 *
 * WHY THIS IS ON SCREEN AT ALL. On iPhone, a notification reaches a resident
 * ONLY if they have added the app to their home screen — Apple allows web push
 * from nowhere else — and no web app can detect that they have not, or ask them
 * to. The app now explains it once, in a card that appears only on an iPhone
 * that has not installed it. This panel is how anybody finds out whether that
 * worked, and it is the only evidence in the argument about whether this council
 * needs an app in the App Store (see NATIVE-APP.md).
 *
 * WHY IT IS THIN. Every number here comes from a table that holds one integer
 * per day, platform and installed-or-not, and nothing else: no resident, no
 * device, no session, no address, no time of day (migration 0210). It cannot be
 * broken down by person because there are no people in it. That is a deliberate
 * limit on what a council may learn from its residents' phones, and the screen
 * states it rather than leaving somebody to ask for a drill-down that does not
 * exist.
 */
function ReachPanel({ reach }: { reach: ResidentAppReach | null }) {
  const rows = (reach?.platforms || []).filter((p) => p.installed + p.browser > 0);
  return (
    <div className="lg-mt-7 lg-pt-5 lg-resident-app-settings__reach-panel-box">
      <h2 className="lg-group-head lg-mt-0" >How residents are running the app</h2>
      <div className="lg-fs-md lg-text-muted lg-mb-3 lg-resident-app-settings__reach-panel-col">
        On an iPhone, council notifications arrive only once the app has been added to the home screen — Apple
        permits them from nowhere else, and no app can detect or ask for it. The app explains this once to iPhone
        users who have not. This is whether it is working.
      </div>
      {rows.length === 0 ? (
        <div className="lg-fs-md lg-text-muted">
          Nothing counted yet. Numbers appear once residents open the app.
        </div>
      ) : (
        <table className="lg-collapse lg-fs-md">
          <caption className="lg-text-left lg-fs-sm lg-text-muted lg-pb-2 lg-resident-app-settings__reach-panel-caption">
            App opens in the last {reach?.days ?? 90} days, counted once per device per day
          </caption>
          <thead>
            <tr>
              <th scope="col" className="lg-resident-app-settings__th-i2">Platform</th>
              <th scope="col" className="lg-resident-app-settings__th-i2">On the home screen</th>
              <th scope="col" className="lg-resident-app-settings__th-i2">In a browser</th>
              <th scope="col" className="lg-resident-app-settings__th-i2">Installed share</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => {
              const total = p.installed + p.browser;
              return (
                <tr key={p.platform}>
                  <th scope="row" className="lg-fw-600 lg-text-left lg-resident-app-settings__th-i6">{PLATFORM_LABEL[p.platform] || p.platform}</th>
                  <td className="lg-resident-app-settings__td-i7">{p.installed.toLocaleString()}</td>
                  <td className="lg-resident-app-settings__td-i7">{p.browser.toLocaleString()}</td>
                  <td className="lg-resident-app-settings__td-i7">{total ? `${Math.round((p.installed / total) * 100)}%` : '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <Lead tone="plain" className="lg-resident-app-settings__lead-i1">
        These are counts and nothing else. No record is kept of which resident, which device or which session — a row
        is a date, a platform, whether it was installed, and a number — so this cannot be broken down by person, and
        it is not exact: one resident using two browsers counts twice.
      </Lead>
    </div>
  );
}
