import React, { useEffect, useState } from 'react';
import { lowcode, ScreenNode, ScreenRule } from './api';
import { DynamicForm } from './DynamicForm';
import { RunList } from './Reports';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import './styles/screens/batch1.css';

/* Renders a single custom-menu target: a metadata form (screen) or a list
 * (query), chosen by an administrator in the navigation designer. */
export function CustomTarget({ targetType, targetKey, label }: { targetType: string; targetKey: string; label?: string }) {
  const [screen, setScreen] = useState<{ layout: ScreenNode; rules: ScreenRule[]; name: string; version: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setError(null); setScreen(null);
    if (targetType === 'screen') lowcode.runtimeScreen(targetKey).then(setScreen as any).catch((e) => setError(e.message));
  }, [targetType, targetKey]);

  /* ---- Every administrator-defined menu target gets the screen heading ------
     This one component renders EVERY custom menu item a council creates, and it
     had no <h1> in any of its three branches. a11y.ts mirrors `main h1` into the
     document title and returns early when it finds none, so opening any custom
     menu item left the browser tab, the window list and the screen reader's
     first announcement all naming the screen before it. WCAG 2.4.2 (Page
     Titled), Level A. The heading is the menu item's own label, which is what
     the officer clicked, falling back to the published name or the key. */
  const heading = label || screen?.name || targetKey;

  // A `url` menu item no longer routes here at all — App opens the link the
  // moment the menu item is clicked, because a menu click should do the thing it
  // names rather than render a page whose entire content is another link to
  // click ("Open <label> ↗", which is what this used to be). This branch remains
  // only for a saved deep link that still lands on the custom-target screen, and
  // it says plainly what to do next.
  if (targetType === 'url') {
    return (
      <div className="lg-app">
        <ScreenTitleBar {...moduleHeader(heading)} />
        <div className="lg-p-6">
          <div className="lg-mb-3 lg-text-muted">“{label || targetKey}” is an external link.</div>
          <button className="lg-text-white lg-fw-600 lg-pointer lg-custom-target__btn-bg-brand-borderless"
            onClick={() => window.open(targetKey, '_blank', 'noopener,noreferrer')}>Open in a new tab ↗</button>
        </div>
      </div>
    );
  }
  if (targetType === 'query') return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader(heading)} />
      <div className="lg-p-6"><RunList queryKey={targetKey} embedded /></div>
    </div>
  );
  // screen
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader(heading)} />
      <div className="lg-p-6">
        {error && <div className="lg-text-danger lg-mb-3 lg-custom-target__box-bg-danger-wash-rounded" role="alert">{error}</div>}
        {screen && <>
          <h2 className="lg-text-brand lg-custom-target__heading-spaced">{screen.name}</h2>
          <div className="lg-text-muted lg-fs-sm lg-mb-4">Published v{screen.version}</div>
          <DynamicForm layout={screen.layout} rules={screen.rules} screenKey={targetKey} version={screen.version} />
        </>}
        {!screen && !error && <div className="lg-text-muted">Loading…</div>}
      </div>
    </div>
  );
}
