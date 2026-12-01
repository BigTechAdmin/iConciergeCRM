import { KeyboardEvent as ReactKeyboardEvent, ReactNode, useEffect, useId, useRef, useState } from 'react';
import './styles/screens/batch5.css';

/**
 * The behaviour every modal in LGERP needs and none of them had.
 *
 * `Drawer` is the wrapper behind every action screen in the product, and the six
 * per-module `Modal` components cover most of the rest. Between them they had no
 * `role="dialog"`, no `aria-modal`, no initial focus, no focus trap, no focus
 * restoration and no Escape key — which meant a keyboard user who opened one had
 * their focus left behind on the page underneath, could tab straight out of the
 * dialog into content the overlay was covering, and had no way at all to dismiss
 * it without a mouse. This hook is the one place that is fixed.
 *
 * What it does, and why each part is there:
 *
 *   • Focus moves to the dialog CONTAINER (not to its first control). A screen
 *     reader then announces the dialog and its title before the user starts
 *     tabbing, and Tab from there walks the dialog in reading order. Focusing
 *     the first control instead skips the title, and on a long form it skips
 *     everything explaining what the form is for.
 *
 *   • Focus is TRAPPED: Tab past the last control wraps to the first, and
 *     Shift+Tab before the first wraps to the last. Without this the tab order
 *     simply continues into the page behind the overlay — visually covered,
 *     still focusable, completely disorienting.
 *
 *   • Escape closes, and stops there. The handler lives on the dialog element
 *     rather than on `document` deliberately: LGERP stacks dialogs (a drawer
 *     opens a drawer), and a document-level listener would close whichever one
 *     happened to register first. On the element, the dialog holding focus is
 *     the one that sees the key, and `stopPropagation` keeps it from reaching an
 *     enclosing one.
 *
 *   • Focus is RESTORED when it unmounts, so closing a row's action screen puts
 *     you back on that row rather than at the top of the document. See
 *     `useDialog`'s `returnFocusTo` below for the three places focus is looked
 *     for, and why "whatever was focused when the dialog mounted" is not on its
 *     own a good enough answer.
 *
 * `onClose` is read through a ref so an inline `onClose={() => …}` (which is
 * every caller) doesn't re-run the effect on every render and steal focus back
 * to the container while somebody is typing.
 */
const FOCUSABLE = [
  'a[href]', 'button:not([disabled])', 'input:not([disabled])',
  'select:not([disabled])', 'textarea:not([disabled])',
  '[contenteditable="true"]', '[tabindex]:not([tabindex="-1"])',
].join(',');

/**
 * Take everything the given element covers out of the accessibility tree, and
 * put it back exactly as it was on unmount.
 *
 * Split out of `useDialog` because the same problem exists for something that is
 * NOT a dialog. `PageShell` draws a full-screen overlay — every menu-launched
 * action screen, the migration wizard, the field designer, and every record page
 * opened from a register, the governance meeting and its running sheet among
 * them. Visually it covers the register underneath completely. Measured on the
 * running build with the meeting screen open, the accessibility tree still held
 * the whole register behind it: 686 exposed nodes, and TWO level-1 headings —
 * the register's and the record's — so a screen-reader user's heading list
 * offered two pages at once, and arrowing past the end of the record walked back
 * into a screen that was not on the display. After: 463 nodes and one heading,
 * the difference being the left menu, which is spared on purpose — see below.
 *
 * `inert` is what fixes it: one attribute takes a subtree out of the
 * accessibility tree and out of hit-testing together. `aria-hidden` goes on
 * beside it for browsers that have not shipped `inert`.
 *
 * It walks siblings up to <body>, so it composes: a drawer opened over a page
 * overlay makes the overlay inert too, and closing either restores exactly what
 * was there before.
 */
const NAV = 'nav, [role="navigation"]';
/* Ask iConcierge (12 November) stays usable while a form is open, because
   filling in the open form is its job. Nothing else is exempt. */
const KEEP_LIVE = '[data-lg-assistant]';

export function useCoveredInert(ref: { current: HTMLElement | null }) {
  useEffect(() => {
    const marked: Array<{ el: HTMLElement; hadInert: boolean; hadHidden: string | null }> = [];

    /* THE NAVIGATION IS NOT COVERED, and must not be neutralised.
     *
     * This is where a page overlay differs from a dialog, and getting it wrong
     * would be worse than the defect it fixes. A dialog has its own way out —
     * Escape, a ×, a Cancel — so `useDialog` can and should make the whole page
     * behind it inert. Several of these overlays have NO exit of their own: the
     * migration wizard and the field designer are left by clicking something
     * else in the left menu, and that is the only way out of them. Marking the
     * menu inert would seal a keyboard user inside a screen with no way back —
     * WCAG 2.1.2, No Keyboard Trap, Level A, and a worse failure than the one
     * being fixed.
     *
     * So: the menu stays live and everything the overlay actually covers goes.
     * That is also the honest structure — this is a page, not a dialog, and on a
     * page the site navigation is meant to stay available.
     *
     * It has to DESCEND rather than skip. The shell wraps the sidebar and the
     * content area in one flex row, so "leave any element that contains a nav
     * alone" leaves the entire application alone: measured, the meeting page
     * went straight back to 469 exposed nodes and two level-1 headings. Walking
     * into such an element and neutralising its non-navigation children is the
     * difference between a fix and a no-op that reads like one.
     */
    const neutralise = (el: HTMLElement) => {
      if (el.matches(NAV)) return;                       // the way out: leave it
      if (el.matches(KEEP_LIVE)) return;                 // Ask iConcierge: leave it
      if (el.querySelector(NAV)) {                       // holds the way out — go in
        for (const child of Array.from(el.children)) {
          if (child instanceof HTMLElement) neutralise(child);
        }
        return;
      }
      marked.push({ el, hadInert: el.hasAttribute('inert'), hadHidden: el.getAttribute('aria-hidden') });
      el.setAttribute('inert', '');
      el.setAttribute('aria-hidden', 'true');
    };

    for (let node: HTMLElement | null = ref.current; node && node !== document.body; node = node.parentElement) {
      const parent = node.parentElement;
      if (!parent) break;
      for (const sib of Array.from(parent.children)) {
        if (sib === node || !(sib instanceof HTMLElement)) continue;
        neutralise(sib);
      }
    }
    return () => {
      for (const m of marked) {
        if (!m.hadInert) m.el.removeAttribute('inert');
        if (m.hadHidden === null) m.el.removeAttribute('aria-hidden');
        else m.el.setAttribute('aria-hidden', m.hadHidden);
      }
    };
    // Once, on mount — the overlay lives for as long as the screen it is.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

/* ===========================================================================
 * WHERE FOCUS GOES WHEN A DIALOG CLOSES
 *
 * "Put it back where it was" is the rule, and on its own it is not enough,
 * because the element it was on can be gone by the time the dialog closes.
 * Two shapes in this product do exactly that, and both were measured failing
 * WCAG 2.4.3 Focus Order (A) with focus landing on `<body>`:
 *
 *   • A DIALOG OPENED FROM A MENU. The account menu's "Change password" item is
 *     unmounted the instant the menu closes behind the dialog. The element the
 *     dialog remembers no longer exists, so there is nothing to give focus back
 *     to. The BUTTON THAT OPENS THE MENU is still on the screen and is where the
 *     user actually came from, so a caller in that shape nominates it.
 *
 *   • A DIALOG WHOSE OWN FIELD TAKES FOCUS FIRST. Child effects run before the
 *     parent's, so a form inside the dialog that focuses its first input has
 *     already done so when this effect reads `document.activeElement`. The
 *     dialog then remembers one of ITS OWN inputs as "the opener", and when it
 *     closes that input is removed with it. This is what the Change Password
 *     dialog was actually doing, and it would have done it however it was
 *     opened. So an element inside the dialog is never remembered as the opener.
 *
 * Hence three candidates, in order: the one the caller nominated, the one that
 * had focus when the dialog opened, and the main content region. `<main>` is a
 * poor destination and a deliberate one: it is the last resort, it is a
 * landmark a screen reader announces, and it is a great deal better than
 * `<body>`, which tells the user nothing and puts them above the whole menu.
 * ===========================================================================*/

/** What a caller may nominate: a ref, or a function returning the element. */
export type FocusTarget = { current: HTMLElement | null } | (() => HTMLElement | null) | null;

export interface DialogOptions {
  /**
   * Where focus should go when this dialog closes, in preference to whatever
   * had it when the dialog opened. Nominate this whenever the control that
   * opened the dialog will not survive it: a menu item, a row that a save
   * removes, a toolbar button on a tab that the action switches away from.
   */
  returnFocusTo?: FocusTarget;
}

function resolveTarget(t: FocusTarget | undefined): HTMLElement | null {
  if (!t) return null;
  try { return typeof t === 'function' ? t() : t.current; } catch { return null; }
}

/** Can this element actually take focus, here, now? An element that has been
 *  unmounted, hidden, disabled or sealed inside an `inert` subtree cannot, and
 *  calling `focus()` on it silently leaves focus on `<body>`. */
function canTakeFocus(el: Element | null): el is HTMLElement {
  if (!el || !(el instanceof HTMLElement)) return false;
  if (el === document.body) return false;
  if (!el.isConnected || typeof el.focus !== 'function') return false;
  if (el.hasAttribute('disabled') || el.closest('[inert]')) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 || r.height > 0;
}

export function useDialog(onClose: () => void, options?: DialogOptions) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  /* Read through a ref for the same reason `onClose` is: the caller writes an
     inline object, and the effect must run once, on mount. */
  const returnToRef = useRef<FocusTarget | undefined>(options?.returnFocusTo);
  returnToRef.current = options?.returnFocusTo;

  useEffect(() => {
    const root = ref.current;
    /* Never remember something INSIDE this dialog as the thing that opened it -
       see the note above. `document.body` is not an opener either. */
    const active = document.activeElement as HTMLElement | null;
    const restoreTo = (active && active !== document.body && !(root && root.contains(active))) ? active : null;
    ref.current?.focus();

    /* ---- Making the dialog modal to ASSISTIVE TECHNOLOGY, not just to Tab ----
     * The focus trap below stops the TAB KEY from leaving the dialog. It does
     * nothing about the other way people read a page. A screen-reader user
     * browsing with the virtual cursor — arrow keys, or the headings / form-fields
     * rotor — walks the DOM, not the tab order. Measured on a drawer opened over
     * the property register, 339 controls were still sitting in that tree behind
     * the overlay, readable and mostly still operable. Visually the dialog was
     * modal; to a blind user it was a panel floating over a page they could
     * wander straight back into, with nothing to tell them they had left it.
     *
     * `inert` is the right fix — it takes a subtree out of the accessibility tree
     * AND out of hit-testing in one attribute — with `aria-hidden` alongside it
     * for browsers that have not shipped inert.
     *
     * It is applied to the dialog's SIBLINGS, walking up to <body>, rather than
     * to one known background element. That covers the app shell, the sidebar and
     * anything already open underneath, which is what LGERP's stacked drawers
     * need: opening a second drawer makes the first inert too, and closing it
     * restores exactly the state that was there before.
     */
    const marked: Array<{ el: HTMLElement; hadInert: boolean; hadHidden: string | null }> = [];
    for (let node: HTMLElement | null = ref.current; node && node !== document.body; node = node.parentElement) {
      const parent = node.parentElement;
      if (!parent) break;
      for (const sib of Array.from(parent.children)) {
        if (sib === node || !(sib instanceof HTMLElement) || sib.matches(KEEP_LIVE)) continue;
        marked.push({ el: sib, hadInert: sib.hasAttribute('inert'), hadHidden: sib.getAttribute('aria-hidden') });
        sib.setAttribute('inert', '');
        sib.setAttribute('aria-hidden', 'true');
      }
    }

    return () => {
      for (const m of marked) {
        if (!m.hadInert) m.el.removeAttribute('inert');
        if (m.hadHidden === null) m.el.removeAttribute('aria-hidden');
        else m.el.setAttribute('aria-hidden', m.hadHidden);
      }
      /* Do not take focus back off whatever has it now. Closing one dialog
         frequently opens the next one (a save closes a drawer and opens a
         receipt), and the one that is closing must not drag focus out of the
         one that just took it. Focus on `<body>`, or still inside this dialog,
         means nothing else has claimed it and restoring is ours to do. */
      const now = document.activeElement;
      if (now && now !== document.body && !(root && root.contains(now))) return;
      /* In order: the destination the caller nominated, the element that had
         focus when the dialog opened, and, only if neither can take it, the
         main content region. */
      const nominated = resolveTarget(returnToRef.current);
      const main = document.getElementById('lg-main') || document.querySelector('main');
      try {
        if (canTakeFocus(nominated)) { nominated.focus(); return; }
        if (canTakeFocus(restoreTo)) { restoreTo?.focus?.(); return; }
        if (canTakeFocus(main)) main.focus();
      } catch { /* a destination that went away between the check and the call */ }
    };
    // Once, on mount. See the note above about `onClose` identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key === 'Escape') { e.stopPropagation(); closeRef.current(); return; }
    if (e.key !== 'Tab') return;
    const root = ref.current; if (!root) return;
    // `offsetParent === null` filters out anything hidden (a collapsed panel, a
    // control behind a `display:none` tab) — tabbing to an invisible control is
    // its own kind of trap.
    const items = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((n) => n.offsetParent !== null);
    if (!items.length) { e.preventDefault(); root.focus(); return; }
    const first = items[0], last = items[items.length - 1];
    const active = document.activeElement as HTMLElement | null;
    if (!active || !root.contains(active) || active === root) {
      // Focus is on the container itself (just opened) — Tab enters the content,
      // Shift+Tab wraps round to the end.
      e.preventDefault(); (e.shiftKey ? last : first).focus(); return;
    }
    if (e.shiftKey && active === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); }
  };

  return { ref, onKeyDown };
}

/* =============================================================================
 * ASKING BEFORE SOMETHING CONSEQUENTIAL — the product's own dialog, not the
 * browser's.
 *
 * ---- What this replaces, and why it had to go -------------------------------
 *
 * The records and disposal screens asked their most consequential questions
 * through `window.confirm` and `window.prompt`: delete a disposal authority,
 * retire a class, remove a per-document override, place a hold over EVERYTHING,
 * release a file safety rule 1 is holding, execute a run that destroys records.
 * Three things are wrong with that on exactly those questions:
 *
 *   • IT IS NOT THE PRODUCT. A grey Chrome strip at the top of the window, in
 *     the browser's font, with "OK" on the button, is where a records manager is
 *     asked to authorise a destruction. Every other decision in LGERP is asked
 *     in a dialog that looks like LGERP and names the action on its button.
 *
 *   • IT IS POOR FOR A SCREEN READER. A native confirm is announced as one
 *     undifferentiated block of text with no structure: the title, the
 *     consequence and the two choices arrive as a single run of speech, there
 *     are no headings, no landmarks, and the wording of the buttons ("OK") says
 *     nothing about what is about to happen. `useDialog` above already solves
 *     every part of this for the rest of the product — role, initial focus, a
 *     trap, Escape, focus restored, and the page behind taken out of the
 *     accessibility tree — and these screens were the ones not using it.
 *
 *   • `window.prompt` CANNOT REQUIRE ANYTHING. Releasing a legal hold asks why,
 *     and a prompt accepts an empty string, a space, or a cancel that is
 *     indistinguishable from an empty answer at the call site. The reason is
 *     written onto the release and is what a council answers an audit with.
 *
 * ---- The rule this component exists to enforce ------------------------------
 *
 * THE CONSEQUENCE SENTENCE SURVIVES. Every one of those prompts had a paragraph
 * written into it saying what the action actually does — "no record in any
 * register can be destroyed while it is in force", "they appear on the due list
 * as Class switched off until you switch it back on". A dialog that replaced
 * those with "Are you sure?" would be worse than the `confirm` it replaced, so
 * `consequence` is a REQUIRED prop and it is rendered as the dialog's
 * description, referenced by `aria-describedby`, so it is read out with the
 * dialog rather than being something a screen-reader user has to go looking for.
 *
 * `role="alertdialog"` rather than `role="dialog"`: this is the ARIA role for a
 * dialog whose whole content is a message requiring a response, and it is what
 * makes a screen reader announce the description immediately on open instead of
 * waiting for the user to arrive at it.
 *
 * ---- The typed reason ------------------------------------------------------
 *
 * `reason` turns the dialog into the one thing `window.prompt` was being used
 * for, done properly: the field is labelled, it is focused when the dialog
 * opens, the confirm button is disabled until it holds something, and a submit
 * with only whitespace in it is refused in words rather than sent. Whitespace
 * matters — " " passed `if (!reason)` in the code this replaces, and a hold
 * released "because of  " is a hold released for no recorded reason at all.
 * ===========================================================================*/

/* =============================================================================
 * A REFUSAL INSIDE A DIALOG — announced, and tied to the field it is about.
 *
 * ---- What was measured -----------------------------------------------------
 * Driven in Chromium across the in-app dialogs (Users and Roles "Add user",
 * "New Property", Finance "New account"), every one of them failed the same
 * three ways:
 *
 *   • NO FIELD CARRIED `aria-invalid`, and no field carried `aria-describedby`
 *     pointing at the message. So "Enter a username" was announced as a loose
 *     sentence with nothing joining it to the box it is about. A screen-reader
 *     user arriving at the username box afterwards was told nothing at all was
 *     wrong with it (WCAG 3.3.1 Error Identification).
 *
 *   • REQUIRED FIELDS WERE MARKED WITH AN ASTERISK INSIDE THE VISIBLE LABEL and
 *     nothing else, and no `aria-required`. The asterisk is also read as part of
 *     the field's name, so the box announced as "Username star" and the fact it
 *     was mandatory was never stated (WCAG 3.3.2 Labels or Instructions).
 *
 *   • THE LIVE REGION ARRIVED WITH ITS MESSAGE ALREADY IN IT. A freshly opened
 *     dialog contained ZERO live regions; a `role="alert"` appeared later
 *     carrying the text. A live region is only live once assistive technology is
 *     already watching it, so a node that arrives with its content already
 *     inside it is, to most screen readers, just new content appearing somewhere
 *     on the page (WCAG 4.1.3 Status Messages).
 *
 * ---- Where the right pattern already was ------------------------------------
 * On the sign-in screen, and only there: both fields carry
 * `aria-describedby="lg-signin-error"` and `aria-invalid`, and the empty
 * `role="alert"` sits in the tree BEFORE there is anything to say. That is the
 * pattern, and the reason it never spread is that it was written inline on one
 * screen rather than living anywhere a dialog could reach it. So it lives here.
 *
 * ---- The rule about WHICH fields get marked ---------------------------------
 * `fail(message, ...fields)` marks only the fields it is given. A refusal with
 * no field named marks NOTHING invalid, because a server saying "the ledger is
 * closed for this period" is not a statement about the Code box, and painting
 * every control in the dialog red on the strength of it is noise that teaches
 * people to ignore the marking.
 * ===========================================================================*/

/** The dialog's error region: always in the DOM, empty until there is something
 *  to say, so the announcement actually happens. */
export function DialogError({ id, message }: { id: string; message?: string | null }) {
  return (
    <div id={id} role="alert" aria-live="assertive">
      {message ? <div className="lg-err lg-mb-3">{message}</div> : null}
    </div>
  );
}

/** The asterisk beside a required field's label. Hidden from assistive
 *  technology on purpose: `aria-required` on the control is what states the
 *  requirement, and an asterisk left in the label is only ever read out as part
 *  of the field's name. */
export function RequiredMark() {
  return <span className="lg-req" aria-hidden="true">*</span>;
}

type RequiredField = { name: string; label: string; filled: boolean };

/** The "Still needed: …" line. See the note inside useDialogForm for why this is
 *  a module-level component rather than a value. */
function StillNeeded({ id, fields }: { id: string; fields: { current: RequiredField[] } }) {
  const gaps = fields.current.filter((f) => !f.filled);
  return (
    <span id={id} role="status" aria-live="polite" className="lg-fs-sm lg-text-warning">
      {gaps.length ? `Still needed: ${gaps.map((g) => g.label).join(', ')}` : ''}
    </span>
  );
}

/** "* marks a field you have to fill in." Drawn only where there is more than
 *  one of them. */
function RequiredLegend({ fields }: { fields: { current: RequiredField[] } }) {
  if (fields.current.length < 2) return null;
  return (
    <div className="lg-hint lg-mb-2">
      <span className="lg-req" aria-hidden="true">*</span> marks a field you have to fill in.
    </div>
  );
}

/**
 * The error contract for a dialog's form. Used as:
 *
 *     const form = useDialogForm();
 *     …
 *     {form.banner}
 *     <input {...form.field('username', { required: true })} … />
 *     …
 *     catch (e) { form.fail(e.message, 'username'); }
 */
export function useDialogForm() {
  const base = useId();
  const errorId = `${base}-error`;
  const whyId = `${base}-why`;
  const [error, setError] = useState<string | null>(null);
  const [invalid, setInvalid] = useState<string[]>([]);
  /* The required fields this form declared THIS RENDER, in the order they are
     drawn, which is the order an officer reads them in. Reset here rather than
     in the consumer: the hook body runs once per render and before any of the
     consumer's JSX, so the list is always exactly what is on screen. A ref, not
     state, because declaring a field is not a change to anything. */
  const required = useRef<RequiredField[]>([]);
  required.current = [];

  /** Report a refusal, naming the field(s) it is about. */
  const fail = (message: string, ...fields: string[]) => { setError(message); setInvalid(fields); };
  const clear = () => { setError(null); setInvalid([]); };

  /**
   * Spread onto an `<input>`, `<select>` or `<textarea>`. `name` is the field's
   * own key and is used only to decide which fields a refusal is about.
   *
   * `aria-describedby` points at the error region ALWAYS, whether or not there
   * is a message, exactly as the sign-in screen does. A describedby added only
   * once the error appears is a relationship the screen reader has to notice
   * changing, and it is the field's own announcement that has to carry it.
   */
  const field = (name?: string, opts?: { required?: boolean }) => ({
    'aria-describedby': errorId,
    'aria-invalid': (error && name != null && invalid.includes(name)) ? true : undefined,
    'aria-required': opts?.required ? true : undefined,
  });

  /* ==========================================================================
   * THE REQUIRED-FIELD RULE, STATED ONCE.
   *
   * ---- WHAT WAS THERE ------------------------------------------------------
   * Three conventions for marking a field required (this asterisk, the word
   * "required" in a hint, and nothing at all), and FOUR HUNDRED AND TEN places
   * where requiredness was expressed ONLY by a disabled save button:
   * `disabled={!name.trim() || !code}`. The officer sees a dead button, is told
   * nothing, and has to work out which of the controls in front of them the
   * button is waiting for. On the property form, which draws 121 controls from
   * the council's own metadata, that is not a hint, it is a puzzle. It is also
   * the single most common thing anybody says is not user-friendly about an ERP.
   *
   * ---- WHAT THE RULE IS ----------------------------------------------------
   *   1. A required field is marked VISIBLY and PROGRAMMATICALLY, and the two
   *      agree: `<RequiredMark />` in the label (aria-hidden, because it would
   *      otherwise be read out as part of the field's name) and `aria-required`
   *      on the control. `require()` below returns the second; the caller writes
   *      the first, next to the words, where a sighted reader looks.
   *   2. Where a form has more than one required field it carries a LEGEND
   *      saying what the marker means. One asterisk beside one label explains
   *      itself; six do not.
   *   3. THE SAVE BUTTON STAYS ENABLED AND VALIDATES ON PRESS.
   *
   * ---- WHY ENABLED-AND-VALIDATE, RATHER THAN DISABLED-AND-EXPLAIN ----------
   * Both were on the table. Enabled wins for three reasons, and the third is
   * the one that settled it:
   *
   *   • A disabled button is not focusable, so a keyboard user cannot reach it
   *     to find out what it is waiting for, and in most browsers it fires no
   *     mouse events either — so it cannot have a tooltip. The one control that
   *     knows the answer is the one control nobody can interrogate.
   *   • `aria-disabled` plus a description would fix the announcement and not
   *     the pointer: a sighted officer still clicks a grey button and gets
   *     nothing at all, which is what they are already complaining about.
   *   • Pressing it is the moment the officer has ASKED the question. That is
   *     when an answer is wanted, and it is the only moment at which moving
   *     their focus somewhere else is help rather than interference. Naming the
   *     first missing field and putting the cursor in it finishes the job
   *     instead of describing it.
   *
   * The missing fields are ALSO named in a line beside the button and in the
   * button's own accessible description, so the answer is available before it is
   * pressed as well as after. That line is not an error: it says what is still
   * needed, in `role="status"`, and it is not red. The red `role="alert"` is for
   * the press that was refused.
   * ========================================================================*/

  /**
   * Declare a required field. Spread the result onto the control, exactly like
   * `field()`, and put `<RequiredMark />` in its label.
   *
   *     <label className="lg-label" htmlFor={form.id('code')}>Code<RequiredMark /></label>
   *     <input {...form.require('code', 'Code', f.code)} className="lg-input" … />
   *
   * `filled` may be the value itself: a string is required to be non-blank, and
   * anything else is required to be neither null nor undefined (0 and false are
   * legitimate answers and are treated as filled).
   */
  const require = (name: string, label: string, filled: unknown) => {
    const ok = typeof filled === 'string' ? filled.trim() !== '' : filled !== null && filled !== undefined && filled !== '';
    required.current.push({ name, label, filled: ok });
    return { id: `${base}-${name}`, ...field(name, { required: true }) };
  };

  /** The id `require()` gave a control, for the label's `htmlFor`. */
  const id = (name: string) => `${base}-${name}`;

  /** The labels of the required fields that are still empty, in reading order. */
  const missing = () => required.current.filter((r) => !r.filled);

  /**
   * Props for the save button. Wraps the caller's own save so the press is
   * refused, explained and focused rather than silently doing nothing.
   *
   * NOT disabled — see the note above. `busy` is the one thing that legitimately
   * disables it, because a second press would submit twice.
   */
  const saveButton = (onSave: () => void, opts?: { busy?: boolean }) => ({
    type: 'button' as const,
    disabled: !!opts?.busy,
    'aria-describedby': whyId,
    onClick: () => {
      const gaps = missing();
      if (gaps.length === 0) { clear(); onSave(); return; }
      const first = gaps[0];
      fail(gaps.length === 1
        ? `${first.label} is required, so nothing was saved.`
        : `${first.label} is required, so nothing was saved. Still needed: ${gaps.map((g) => g.label).join(', ')}.`,
      ...gaps.map((g) => g.name));
      /* Focus last, after the refusal is in the tree: a screen reader reading
         the newly focused field announces its name, its invalid state and the
         description that now carries the sentence, in that order, which is the
         whole answer in one move. */
      const el = document.getElementById(`${base}-${first.name}`) as HTMLElement | null;
      el?.focus();
    },
  });

  /* BOTH OF THE NEXT TWO ARE ELEMENTS OF MODULE-LEVEL COMPONENTS, DELIBERATELY.
   *
   * Two reasons, and they pull the same way:
   *
   *   • `required.current` is filled in by the `require()` calls inside the
   *     caller's JSX, which run AFTER this hook's body. A value computed here
   *     would always be one render behind — empty on the first one. A child
   *     component renders after its parent has returned its tree, so it reads
   *     the finished list.
   *   • The component has to be declared at MODULE level rather than in here. A
   *     component defined inside the hook is a new type on every render, so
   *     React unmounts the old one and mounts a new one, which replaces the DOM
   *     node — and a live region that is replaced rather than changed announces
   *     nothing, which is the same defect the confirmation banners had.
   */

  /** The line beside the save button, and the button's accessible description.
   *  Empty, and occupying nothing, once every required field is filled. */
  const whyDisabled = <StillNeeded id={whyId} fields={required} />;

  /** What the asterisk means. Render it once, at the top of the form; it draws
   *  nothing at all where there is only one required field, because one asterisk
   *  beside one label explains itself. */
  const requiredLegend = <RequiredLegend fields={required} />;

  const banner = <DialogError id={errorId} message={error} />;

  return {
    errorId, error, invalid, fail, clear, field, banner,
    require, id, missing, saveButton, whyDisabled, requiredLegend,
  };
}

/** What a caller has to say to ask a question. `consequence` is not optional. */
export interface ConfirmRequest {
  /** The question, as a question. Named on the dialog and as its heading. */
  title: string;
  /**
   * WHAT HAPPENS IF THEY SAY YES. The sentence(s) that were in the `confirm`.
   * Newlines in a string are rendered as paragraphs, so the prompts' own `\n\n`
   * paragraphing carries across unchanged.
   */
  consequence: ReactNode;
  /** The button's own words — "Delete the authority", never "OK". */
  confirmLabel: string;
  cancelLabel?: string;
  /** Red confirm button: this destroys, deletes or retires something. */
  danger?: boolean;
  /**
   * ASK FOR ONE VALUE, AND REFUSE TO PROCEED WITHOUT A GOOD ONE.
   *
   * Named `reason` because that is what it was built for and what most callers
   * still use it for. It is now the general "one field" slot, because the
   * alternative was twenty screens keeping `window.prompt` — an unstyled grey
   * box that cannot be validated, cannot be described to a screen reader, and
   * silently returns a string the caller then has to guess about. A transfer
   * amount typed as "abc" into a prompt did nothing at all and said nothing at
   * all; here it is refused in a sentence.
   */
  reason?: {
    label: string;
    hint?: string;
    placeholder?: string;
    /** 'number' validates it as one and gives a numeric keypad on a phone. */
    type?: 'text' | 'number';
    /** What the field starts with — an existing value being amended. */
    initial?: string;
    /** false lets the dialog be confirmed with the field left empty. */
    required?: boolean;
    /** An extra rule. Return a sentence to refuse with, or null to accept. */
    validate?: (value: string) => string | null;
    /** Refusal shown when a required field is empty. Written per caller,
     *  because "a reason is required" is wrong on a field asking for money. */
    requiredMessage?: string;
  };
}

/** Split a plain-string consequence on blank lines so the prompts' paragraphs
 *  stay paragraphs. Anything richer is a ReactNode and is rendered as given. */
function paragraphs(text: ReactNode): ReactNode {
  if (typeof text !== 'string') return text;
  return text.split(/\n{2,}/).map((p, i) => (
    <p key={i} className="lg-dialog__para">{p}</p>
  ));
}

export function ConfirmDialog({ request, busy, onConfirm, onCancel }: {
  request: ConfirmRequest;
  busy?: boolean;
  /** The typed reason, or '' where the dialog did not ask for one. */
  onConfirm: (reason: string) => void;
  onCancel: () => void;
}) {
  const dialog = useDialog(onCancel);
  const titleId = useId();
  const bodyId = useId();
  const reasonId = useId();
  const [reason, setReason] = useState(request.reason?.initial ?? '');
  /* The same contract every other dialog now uses: the region is mounted empty
     and only its text is written, and the refusal is joined to the box it is
     about rather than floating beneath it. */
  const form = useDialogForm();
  const err = form.error;
  const reasonRef = useRef<HTMLInputElement>(null);

  /* Focus the reason field when there is one. `useDialog` focuses the CONTAINER
     on purpose — a screen reader then announces the dialog and its description
     before anybody starts typing — but where the dialog's whole purpose is to
     collect one sentence, leaving the caret outside the only field makes the
     dialog feel broken to a sighted keyboard user. This runs after it, so the
     announcement still happens first. */
  useEffect(() => {
    if (!request.reason) return;
    const t = setTimeout(() => reasonRef.current?.focus(), 60);
    return () => clearTimeout(t);
  }, [request.reason]);

  const asks = !!request.reason;
  const mandatory = asks && request.reason!.required !== false;
  const given = reason.trim();

  /** What is wrong with what has been typed, in a sentence, or null. */
  const problem = (): string | null => {
    if (!asks) return null;
    if (mandatory && !given) {
      return request.reason!.requiredMessage
        || 'A reason is required. It is written onto the record and is what the council answers an audit with.';
    }
    if (!given) return null;
    if (request.reason!.type === 'number') {
      const n = Number(given);
      /* The failure `window.prompt` could not report. A caller doing
         `if (!Number(a)) return;` after a prompt gave the officer a dialog that
         accepted "abc", closed, and did nothing whatsoever. */
      if (!Number.isFinite(n)) return `"${given}" is not a number. Enter an amount using digits, for example 1250.00`;
    }
    return request.reason!.validate ? request.reason!.validate(given) : null;
  };

  const submit = () => {
    const bad = problem();
    if (bad) {
      /* Refused in words rather than silently doing nothing, and the button is
         also disabled — belt and braces, because a form submitted with Enter
         does not consult a disabled button in every browser. */
      form.fail(bad, 'reason');
      reasonRef.current?.focus();
      return;
    }
    onConfirm(given);
  };


  return (
    /* Centred, not a side drawer: this is a question, not a screen, and the two
       should not look alike. The backdrop deliberately does NOT close it — a
       stray click must never answer a question about destroying records. */
    <div className="lg-overlay lg-justify-center lg-items-center lg-dialog__confirm-dialog-box">
      <div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="alertdialog" aria-modal="true"
        aria-labelledby={titleId} aria-describedby={bodyId} tabIndex={-1} className="lg-flex lg-col lg-dialog__confirm-dialog-panel">
        <div className="lg-dialog__confirm-dialog-box-2">
          <h2 id={titleId} className="lg-m-0 lg-fs-lg lg-fw-800 lg-text-ink lg-dialog__confirm-dialog-heading">
            {request.title}
          </h2>
        </div>
        <div id={bodyId} className="lg-fs-base lg-text-ink lg-dialog__confirm-dialog-box-3">
          {paragraphs(request.consequence)}
          {asks && (
            <div className="lg-field lg-mt-2">
              <label className="lg-label" htmlFor={reasonId}>
                {request.reason!.label}{mandatory && <RequiredMark />}
              </label>
              <input id={reasonId} ref={reasonRef} className="lg-input" value={reason} required={mandatory}
                type={request.reason!.type === 'number' ? 'number' : 'text'}
                step={request.reason!.type === 'number' ? 'any' : undefined}
                {...form.field('reason', { required: mandatory })}
                aria-describedby={[form.errorId, request.reason!.hint ? `${reasonId}-h` : null].filter(Boolean).join(' ')}
                placeholder={request.reason!.placeholder}
                onChange={(e) => { setReason(e.target.value); if (err) form.clear(); }}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } }} />
              {request.reason!.hint && (
                <div id={`${reasonId}-h`} className="lg-hint">{request.reason!.hint}</div>)}
            </div>
          )}
          {form.banner}
        </div>
        <div className="lg-drawer-foot lg-mt-4 lg-dialog__confirm-dialog-box-4 lg-dialog__div-i1">
          <button className="lg-btn--ghost" onClick={onCancel}>{request.cancelLabel || 'Cancel'}</button>
          {/* `!!busy` is the DOUBLE-SUBMIT GUARD, which is the one thing the note
              above `require()` says legitimately disables a button. `mandatory &&
              !given` is belt and braces over `submit()`, which already refuses in
              words and focuses the box — see the comment inside it. */}
          <button className={`lg-btn ${((request.danger)) ? 'lg-dialog__button-i2--v1a' : ''}`}
            title={mandatory && !given ? 'Fill in the reason first.' : undefined} disabled={!!busy || (mandatory && !given)} onClick={submit}>
            {busy ? 'Working…' : request.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * THE `window.confirm` SHAPE, WITHOUT `window.confirm`.
 *
 * Every call site this replaces read `if (!confirm(…)) return;` in the middle of
 * an async action. Rewriting each of them into a state machine — open a dialog,
 * remember what to do next, do it in a callback — is how the consequence
 * sentences get lost, because the sentence ends up somewhere other than the code
 * that acts on the answer.
 *
 * So this hook keeps the call site's shape:
 *
 *     if (await ask({ title: …, consequence: …, confirmLabel: … }) === null) return;
 *
 * `null` is a cancel (Escape, the × of the backdrop, the Cancel button); a
 * string is a yes, and it carries the typed reason where one was asked for. The
 * dialog it renders is returned as `node`, which the screen drops into its tree.
 */
/* ============================================================================
 * CANCEL, HONESTLY.
 *
 * The census counted 238 Cancel buttons and THREE screens that track whether
 * anything has been typed. On the property form, which draws 121 controls, that
 * means Cancel silently throws away however long somebody has spent filling it
 * in, with no question asked and nothing to undo it with. It is the same defect
 * as the disabled save button and the opposite way round: the product knows
 * something the officer is not told.
 *
 * This is the shared answer, built on `useConfirm` — the product's ONE question
 * dialog — rather than a fourth one. Wrap the close:
 *
 *     const guard = useDiscardGuard(onClose, () => dirty);
 *     …
 *     {guard.node}
 *     <button onClick={guard.close}>Cancel</button>
 *
 * `isTyped` is a FUNCTION, called at the moment Cancel is pressed, so it reads
 * the form as it is then rather than as it was when the component rendered.
 *
 * When nothing has been typed it closes straight away: a question asked over an
 * empty form is the kind of confirmation people learn to click through, and that
 * is how a confirmation stops protecting anything.
 * ==========================================================================*/
export function useDiscardGuard(onClose: () => void, isTyped: () => boolean, what = 'this form') {
  const confirm = useConfirm();
  const close = async () => {
    if (!isTyped()) { onClose(); return; }
    const answer = await confirm.ask({
      title: 'Discard what you have typed?',
      consequence: `Nothing on ${what} has been saved. Closing it now throws away everything you have filled in, and there is no way to get it back.`,
      confirmLabel: 'Discard it',
      cancelLabel: 'Keep editing',
      danger: true,
    });
    if (answer !== null) onClose();
  };
  return { close, node: confirm.node };
}

export function useConfirm() {
  const [state, setState] = useState<
    { request: ConfirmRequest; resolve: (v: string | null) => void } | null>(null);

  const ask = (request: ConfirmRequest) =>
    new Promise<string | null>((resolve) => setState({ request, resolve }));

  const done = (v: string | null) => { state?.resolve(v); setState(null); };

  const node = state
    ? <ConfirmDialog request={state.request} onCancel={() => done(null)} onConfirm={(r) => done(r)} />
    : null;

  return { ask, node };
}
