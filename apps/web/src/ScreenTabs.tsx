import { ReactNode, useEffect, useId, useRef, useState } from 'react';
import { cssVars, cssPx } from './ui';
import './styles/screens/batch4.css';

/* =============================================================================
 * CHUNKING A HEAVY SCREEN, ONCE, FOR EVERY SCREEN THAT NEEDS IT.
 *
 * ======================== WHY THIS EXISTS ====================================
 *
 * Several administration screens had grown into one long vertical scroll: every
 * panel, every explanation and every register stacked, two and a half screens
 * deep, with no way to put any of it away. EDRMS Drop Folder was two and a half
 * screens at a 900-pixel viewport, of which the first screen and a half was
 * entirely prose and summary — so an officer who came to look at the queue
 * scrolled past about a thousand words to reach it, every time.
 *
 * That is not a wording problem and it cannot be fixed by cutting the words.
 * Most of them are load-bearing: "written is not captured" is the safety idea
 * the whole module exists for, and "there is no text box for a path and there
 * must never be one" is a security decision somebody will otherwise undo. The
 * problem is that EVERYTHING WAS AT ONCE. So the fix is two shapes, and they go
 * together:
 *
 *   • ScreenTabs — one screen becomes the three or four JOBS somebody actually
 *     arrives to do, and only one is on the screen at a time. Nothing is
 *     removed; it is put where it belongs.
 *
 *   • Explainer — the paragraph that explains WHY stops being always-on and
 *     becomes one visible line with the rest a click away. The words survive
 *     intact, which is the point: a screen that is quieter because it now lies
 *     by omission is worse than the loud one.
 *
 * ========================= WHY NOT ANOTHER HAND-ROLLED TAB STRIP =============
 *
 * There were eight of them in apps/web/src when this was written, each a
 * `.map()` over labels with `role="tab"` and a coloured bottom border. Between
 * them they got the same three things wrong, because every copy was written
 * from the one beside it:
 *
 *   1. NO TABLIST AND NO TABPANEL. `role="tab"` on its own is not a tab: a
 *      screen reader announces "tab" with no set, no position and no "3 of 5",
 *      and the panel below is not associated with anything, so moving into it
 *      says nothing about what it belongs to. ARIA's own authoring practices
 *      require the three roles together or none of them.
 *   2. NO ARROW KEYS. A tab strip is ONE stop in the tab order and the arrow
 *      keys move between the tabs inside it. Every copy made each tab its own
 *      stop, so a keyboard user tabbing through a screen with six tabs pressed
 *      Tab six times before reaching the content, and Home and End did nothing.
 *   3. NOTHING REMEMBERED. Changing a setting and coming back put the officer
 *      on the first tab again, which on a screen whose work is on the fourth is
 *      how a product teaches people to use the browser's Back button instead.
 *
 * Fixing that in one place is the whole argument for this file.
 * ===========================================================================*/

/**
 * The tab this screen was last on, for a parent that holds the selection
 * itself. Same key and same storage as the uncontrolled path, so a controlled
 * screen does not quietly lose the remembering the others get.
 */
export function rememberedTab(remember: string, keys: string[]): string {
  try {
    const saved = sessionStorage.getItem(`lgerp.tab.${remember}`);
    if (saved && keys.includes(saved)) return saved;
  } catch { /* storage blocked — the first tab is a fine answer */ }
  return keys[0];
}

export interface ScreenTab {
  /** Stable key — it is what is remembered, so it must not be the label. */
  key: string;
  label: string;
  /** Drawn after the label: a count, a warning dot, whatever the screen needs. */
  badge?: ReactNode;
  /** One short line under the strip when this tab is showing. */
  lead?: ReactNode;
  render: () => ReactNode;
}

/**
 * A tab strip, its panel, and the keyboard behaviour both are supposed to have.
 *
 * `remember` is a storage key. Passing one keeps the chosen tab for the session
 * so that saving a setting and coming back does not throw the officer onto the
 * first tab. It is sessionStorage rather than localStorage deliberately: which
 * tab somebody was on is a fact about THIS sitting at the machine, and a shared
 * council PC should not open tomorrow on whatever the last person was doing.
 * Wrapped, because a browser with storage blocked must still render the screen.
 */
export function ScreenTabs({ tabs, remember, right, value, onChange }: {
  tabs: ScreenTab[];
  remember?: string;
  /** Anything that belongs on the strip itself, at the far end. */
  right?: ReactNode;
  /* ---- CONTROLLED, WHEN SOMETHING ON ONE TAB OPENS ANOTHER ----------------
     Splitting a screen into tabs breaks every control that used to say "see
     below". On EDRMS Drop Folder the summary tiles scroll to the queue and
     filter it, and once the queue moved to its own tab that click set a filter
     on something nobody could see — a silent loss of a feature, which is the
     specific way tabbing a screen goes wrong. So a parent can hold the
     selection and send somebody to the right tab. Uncontrolled stays the
     normal case; pass both or neither. */
  value?: string;
  onChange?: (key: string) => void;
}) {
  const uid = useId();
  const keys = tabs.map((t) => t.key);
  const [own, setOwn] = useState<string>(() => {
    if (remember) {
      try {
        const saved = sessionStorage.getItem(`lgerp.tab.${remember}`);
        if (saved && keys.includes(saved)) return saved;
      } catch { /* storage blocked — the first tab is a fine answer */ }
    }
    return keys[0];
  });
  const active = value ?? own;
  const setActive = (k: string) => { if (onChange) onChange(k); else setOwn(k); };
  /* A tab that disappears (a permission, a feature switched off) must not leave
     a blank panel: fall back rather than render nothing. */
  const current = keys.includes(active) ? active : keys[0];
  useEffect(() => {
    if (!remember) return;
    try { sessionStorage.setItem(`lgerp.tab.${remember}`, current); } catch { /* ignore */ }
  }, [remember, current]);

  const btns = useRef<(HTMLButtonElement | null)[]>([]);
  /* ARROW KEYS, HOME AND END — the behaviour that makes this a tab strip rather
     than a row of buttons. Focus moves and selection follows, which is the
     "automatic activation" pattern: correct here because every panel is already
     rendered from local state and nothing is fetched by changing tab. */
  const onKey = (e: React.KeyboardEvent, i: number) => {
    const last = tabs.length - 1;
    let next = -1;
    if (e.key === 'ArrowRight') next = i === last ? 0 : i + 1;
    else if (e.key === 'ArrowLeft') next = i === 0 ? last : i - 1;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = last;
    if (next < 0) return;
    e.preventDefault();
    setActive(tabs[next].key);
    btns.current[next]?.focus();
  };

  const tab = tabs.find((t) => t.key === current) ?? tabs[0];
  return (
    <div>
      <div className="lg-flex lg-items-end lg-gap-1 lg-mb-4 lg-wrap lg-screen-tabs__box">
        <div role="tablist" aria-label="Sections of this screen" className="lg-flex lg-gap-1 lg-wrap">
          {tabs.map((t, i) => {
            const on = t.key === current;
            /* ROVING TABINDEX: the strip is one stop in the tab order and the
               arrows move within it, so only the selected tab is reachable by
               Tab. Without this a six-tab screen cost six Tab presses to get
               past, which is what every hand-rolled copy did. */
            return (
              <button key={t.key} type="button" role="tab" id={`${uid}-t-${t.key}`}
                aria-selected={on} aria-controls={`${uid}-p-${t.key}`} tabIndex={on ? 0 : -1}
                ref={(el) => { btns.current[i] = el; }}
                onKeyDown={(e) => onKey(e, i)} onClick={() => setActive(t.key)}
                className={`lg-pointer lg-fs-base lg-inline-flex lg-items-center lg-gap-2 lg-screen-tabs__button lg-screen-tabs__button-i1 ${(on) ? 'lg-screen-tabs__button-i1--v1a' : 'lg-screen-tabs__button-i1--v1b'}`}>
                {t.label}
                {t.badge}
              </button>
            );
          })}
        </div>
        {right && <div className="lg-ml-auto lg-pb-2">{right}</div>}
      </div>
      <div role="tabpanel" id={`${uid}-p-${tab.key}`} aria-labelledby={`${uid}-t-${tab.key}`} tabIndex={0}>
        {tab.lead && <div className="lg-fs-base lg-mb-4 lg-screen-tabs__text">{tab.lead}</div>}
        {tab.render()}
      </div>
    </div>
  );
}

/**
 * A count, or a warning, beside a tab's label.
 *
 * Never colour alone: a tab that needs attention says so in a number and a
 * title, so that somebody who cannot tell amber from grey still knows which tab
 * to open. `tone="warn"` is for a count that is a problem, not for a count that
 * is merely large.
 */
export function TabBadge({ n, tone = 'plain', title }: { n: number | null | undefined; tone?: 'plain' | 'warn'; title?: string }) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return null;
  const warn = tone === 'warn';
  return (
    <span title={title} className={`lg-fs-xs lg-fw-700 lg-screen-tabs__tab-badge-text lg-screen-tabs__span-i2 ${(warn) ? 'lg-screen-tabs__span-i2--v1a' : 'lg-screen-tabs__span-i2--v1b'}`} style={cssVars({ '--lg-screen-tabs-i2-border': cssPx(`1px solid ${warn ? 'var(--lg-amber-200-7)' : 'var(--lg-brand-edge)'}`) })}>{v > 999 ? '999+' : v}</span>
  );
}

/* =============================================================================
 * THE PARAGRAPH THAT EXPLAINS WHY, PUT AWAY WITHOUT BEING LOST.
 *
 * The temptation on a screen somebody calls overwhelming is to delete the
 * explanations, and on these screens that would be the wrong trade every time:
 * they are what stops an officer claiming custody of a document the EDRMS never
 * received, or typing a server path into a browser. A screen that is calm
 * because it stopped telling the truth is worse than a screen that is loud.
 *
 * So: ONE LINE STAYS VISIBLE, and it has to carry the whole meaning on its own,
 * because most people will never open the rest. The detail sits behind a
 * summary that names what is inside it rather than saying "more" — "Why
 * written is not captured" tells somebody whether they need it; "Learn more"
 * makes them open it to find out.
 *
 * Built on <details>, which gets keyboard operation, the disclosure triangle and
 * the screen-reader announcement from the browser rather than from us, and which
 * is findable by the browser's own Find on this page in current browsers.
 * ===========================================================================*/
/* =============================================================================
 * THE SCREEN LEAD: one line on screen, the rest one click away.
 *
 * Every screen in this product opens by saying what it is for, and a good many
 * of them say it in a paragraph. Read once, that paragraph is the reason the
 * screen makes sense. Read every day, it is a wall between an officer and the
 * work, and that is the complaint this exists to answer: "sometimes there is
 * too much text on the screen".
 *
 * NOTHING IS DELETED. The lead keeps its first sentence, which has to carry the
 * meaning on its own, and the rest goes behind a disclosure that NAMES what is
 * inside it. Both halves are in the page either way, so the browser's own Find,
 * a screen reader and the measurement sweep all still reach every word.
 *
 * It takes the text as children, in the shape screens already write it:
 *
 *   a single string          split after its first sentence (see splitLead);
 *   <b>A lead.</b> then more the bold opener stays, the rest is put away;
 *   anything else            left exactly as it is, because a block that is
 *                            not prose is not a paragraph to shorten.
 *
 * A short lead is left alone: a disclosure on one line is more furniture than
 * prose, and the threshold is the same one Panel uses.
 * ===========================================================================*/
const LEAD_KEEP = 190;

/** Split a lead after its first sentence, when that is worth doing. Mirrors
 *  Panel's rule in RatesFunctions.tsx, deliberately: two different answers to
 *  "how long is too long" would show up as two different screens. */
function splitSentence(text: string): { lead: string; rest: string } {
  const t = String(text || '').trim();
  if (t.length <= LEAD_KEEP) return { lead: t, rest: '' };
  const m = /[.?!]\s+(?=[A-Z“"(])/.exec(t);
  if (!m) return { lead: t, rest: '' };
  const cut = m.index + 1;
  const lead = t.slice(0, cut).trim();
  const rest = t.slice(cut).trim();
  if (!rest || lead.length > LEAD_KEEP) return { lead: t, rest: '' };
  return { lead, rest };
}

export function Lead({ summary, children, className, tone = 'tint' }: {
  /** Names what is behind the disclosure. Never "More" or "Read more". */
  summary?: string;
  children: ReactNode;
  /** The screen's own class, for a margin or width different from the default. */
  className?: string;
  /** 'tint' is the tinted note every screen opens with; 'plain' drops the box. */
  tone?: 'tint' | 'plain';
}) {
  // The box is the lg-lead class (components.css); 'plain' drops the tint and border.
  const kids = Array.isArray(children) ? children.filter((c) => c !== null && c !== undefined && c !== false) : [children];
  let visible: ReactNode = children;
  let hidden: ReactNode = null;

  if (kids.length === 1 && typeof kids[0] === 'string') {
    const { lead, rest } = splitSentence(kids[0] as string);
    visible = lead; hidden = rest || null;
  } else if (kids.length > 1) {
    /* ---- THE CUT IS AT A FULL STOP, NOT AT A CHILD BOUNDARY --------------
       Screens write their lead with emphasis in the middle of it:

         The other organisations that own things, as <b>this council</b>
         records them. Nothing here reaches a resident until …

       which React hands over as several children. Cutting at the first child
       would leave "The other organisations that own things, as" on screen and
       put the verb away, which is worse than the long paragraph was. So the
       walk accumulates children until the text it has ENDS A SENTENCE and is
       long enough to stand on its own, splitting the string it is in the
       middle of when that is where the sentence ends. */
    const head: ReactNode[] = [];
    const tail: ReactNode[] = [];
    let seen = 0, done = false;
    for (const k of kids) {
      if (done) { tail.push(k); continue; }
      if (typeof k === 'string') {
        const m = seen >= 40 ? /[.?!](\s+|$)/.exec(k) : null;
        if (m && seen + m.index >= 40) {
          const cut = m.index + 1;
          head.push(k.slice(0, cut));
          const rest = k.slice(cut).trim();
          if (rest) tail.push(rest);
          done = true;
          continue;
        }
        seen += k.length;
        head.push(k);
        /* A string that ends on a full stop of its own (the <b>Opener.</b>
           shape puts the stop inside the bold, so the next string starts the
           detail) ends the lead too. */
        if (seen >= 40 && /[.?!]\s*$/.test(k)) done = true;
      } else {
        const t = typeof (k as any)?.props?.children === 'string' ? (k as any).props.children as string : '';
        seen += t.length || 12;
        head.push(k);
        if (seen >= 40 && /[.?!]\s*$/.test(t)) done = true;
      }
    }
    const tailLen = tail.reduce((n: number, k: any) => n + (typeof k === 'string' ? k.length : 60), 0);
    if (done && tailLen >= 140) { visible = head; hidden = tail; }
  }

  return (
    <div className={`lg-lead${tone === 'plain' ? ' lg-lead--plain' : ''}${className ? ' ' + className : ''}`}>
      <div>{visible}</div>
      {hidden && (
        <Explainer summary={summary || 'The rest of this note'} className="lg-mt-1">{hidden}</Explainer>
      )}
    </div>
  );
}

export function Explainer({ summary, children, className }: {
  /** Names what is inside. Not "More", not "Learn more". */
  summary: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <details className={className || 'lg-mt-2'}>
      <summary className="lg-pointer lg-fs-md lg-text-brand lg-fw-600 lg-screen-tabs__explainer-summary">
        {summary}
      </summary>
      <div className="lg-fs-md lg-mt-2 lg-pl-1 lg-screen-tabs__explainer-text">
        {children}
      </div>
    </details>
  );
}

/**
 * A heading for a block inside a tab, with its one explanatory line beside it.
 *
 * Exists so that a screen broken into tabs does not immediately grow a second
 * crop of hand-made headings in four different weights, which is what the
 * screens being fixed here had.
 */
export function PanelHead({ title, lead, right }: { title: string; lead?: ReactNode; right?: ReactNode }) {
  return (
    <div className="lg-flex lg-items-baseline lg-gap-3 lg-wrap lg-mb-2">
      <div>
        <div className="lg-fs-sm lg-fw-700 lg-text-muted lg-uppercase lg-screen-tabs__panel-head-text">{title}</div>
        {lead && <div className="lg-fs-md lg-text-ink lg-mt-1 lg-screen-tabs__panel-head-text-2">{lead}</div>}
      </div>
      {right && <div className="lg-ml-auto">{right}</div>}
    </div>
  );
}
