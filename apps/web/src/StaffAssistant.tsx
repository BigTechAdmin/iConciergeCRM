import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from './api';

/* =============================================================================
 * ASK iCONCIERGE (12 November): the staff assistant, on every screen.
 *
 * The officer says what they want. The assistant takes them to the screen that
 * does it (any menu row they can reach: the menu registers every row here as it
 * is drawn, so the list is exactly the officer's own menu), shows the steps,
 * opens the "+ New" form where the task is to create something, and fills in
 * the boxes it can from what the officer said. It never presses Save, Run,
 * Issue, Post or Delete: the officer checks the form and saves it themselves,
 * with their own permissions. Runs that change many records (a levy, a pay run)
 * get the screen and the explanation only.
 * ===========================================================================*/
type Screen = { key: string; label: string; section: string; open: () => void };
const registry = new Map<string, Screen>();
/** Called by the menu for every row it draws. */
export function registerAssistantScreen(key: string, label: string, section: string, open: () => void) {
  registry.set(key, { key, label, section, open });
}

type Plan = {
  prefill?: { permitType: string | null; customer: string | null }; fillText?: string; reply: string; screenKey: string | null; screenLabel: string | null; steps: string[]; intent: string; caution: string | null; alternatives: Array<{ key: string; label: string; section: string }>; ai: boolean; stages?: Array<{ title: string; screenKey: string | null; screenLabel: string | null; steps: string[] }> };
type Msg = { who: 'me' | 'bot'; text: string; plan?: Plan; filled?: string[] };

const SAFE_TO_PRESS = /^\s*(\+|＋)?\s*(new|create|add)\b|^\s*\+|^\s*lodge (a|an|for)\b/i;
/* "Lodge a permit" and "Lodge for a customer" OPEN a form; "Lodge permit" saves one. */
const OPENS_A_FORM = /^\s*(\+|＋)?\s*lodge (a|an|for)\b/i;
const NEVER_PRESS = /\b(save|run|issue|post|delete|remove|submit|approve|send|pay|levy|cancel|confirm|lodge|book|publish)\b/i;

/* The boxes on the open form: the top dialog if one is open, else the screen. */
function formRoot(): HTMLElement | null {
  const dialogs = [...document.querySelectorAll<HTMLElement>('[role="dialog"], .lg-drawer, .lg-modal')].filter((d) => d.offsetParent !== null && !d.closest('.lg-assist'));
  return dialogs[dialogs.length - 1] || document.getElementById('lg-main');
}
function labelOf(el: HTMLElement): string {
  const lab = (el as HTMLInputElement).labels?.[0]?.textContent
    || el.getAttribute('aria-label')
    || (el.getAttribute('aria-labelledby') ? document.getElementById(el.getAttribute('aria-labelledby')!)?.textContent : '')
    || el.closest('.lg-field')?.querySelector('.lg-label')?.textContent
    || (el.previousElementSibling?.classList.contains('lg-label') ? el.previousElementSibling.textContent : '')
    || el.closest('label')?.textContent
    || el.getAttribute('placeholder') || '';
  return String(lab).replace(/\*/g, '').replace(/\s+/g, ' ').trim().slice(0, 120);
}
function collectFields() {
  const root = formRoot(); if (!root) return [];
  const els = [...root.querySelectorAll<HTMLElement>('input, select, textarea')].filter((el) => {
    const t = (el as HTMLInputElement).type;
    if (el.closest('.lg-assist, .lg-sidebar, [data-noprint]')) return false;
    if (['hidden', 'password', 'file', 'submit', 'button', 'search'].includes(t)) return false;
    if ((el as HTMLInputElement).disabled || (el as HTMLInputElement).readOnly) return false;
    if (el.offsetParent === null) return false;
    if (/filter/i.test(el.getAttribute('placeholder') || '')) return false;
    return true;
  });
  return els.map((el, i) => {
    const id = `f${i}`; el.setAttribute('data-lg-assist', id);
    const type = el.tagName === 'SELECT' ? 'select' : el.tagName === 'TEXTAREA' ? 'textarea' : ((el as HTMLInputElement).type || 'text');
    const options = el.tagName === 'SELECT' ? [...(el as HTMLSelectElement).options].map((o) => o.text.trim()).filter(Boolean) : undefined;
    return { id, label: labelOf(el), type, options, el };
  }).filter((f) => f.label);
}
function setValue(el: HTMLElement, v: string): boolean {
  if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
    const want = /^(y|yes|true|1|on|ticked)$/i.test(v);
    if (el.checked !== want) el.click();
    return true;
  }
  let val = v;
  if (el instanceof HTMLSelectElement) {
    const o = [...el.options].find((x) => x.text.trim().toLowerCase() === v.toLowerCase()) || [...el.options].find((x) => x.text.toLowerCase().includes(v.toLowerCase()));
    if (!o) return false; val = o.value;
  }
  if (el instanceof HTMLInputElement && el.type === 'date') {
    const m = v.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/); if (m) val = `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  }
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, val);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  el.classList.add('lg-assist-filled');
  setTimeout(() => el.classList.remove('lg-assist-filled'), 6000);
  return true;
}
/* Press the screen's own "+ New" button: the one press the assistant makes, and
   only on a button whose words say it opens a new blank form. */
function pressNew(): boolean {
  const main = document.getElementById('lg-main'); if (!main) return false;
  const btn = [...main.querySelectorAll<HTMLButtonElement>('button')].find((b) => {
    const t = (b.textContent || '').replace(/\s+/g, ' ').trim();
    return b.offsetParent !== null && !b.disabled && t.length > 0 && t.length < 40 && SAFE_TO_PRESS.test(t) && (OPENS_A_FORM.test(t) || !NEVER_PRESS.test(t));
  });
  if (!btn) return false;
  btn.click();
  return true;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/* A form is open in a drawer or dialog (not just a list screen). */
const formIsOpen = () => { const r = formRoot(); return !!r && r.id !== 'lg-main'; };
/* "name is Rex, breed is Kelpie", "email jo@x.com", "$85": details for the open
   form, not a new task. A new task names one ("register a dog", "open fees"). */
const looksLikeDetails = (m: string) =>
  /\b(is|are)\b|[:=]|@|\$\s?\d|\b\d{1,2}\/\d{1,2}\/\d{4}\b|\b0[2-478](?:[ -]?\d){8}\b/i.test(m)
  && !/^(open|go to|take me|show me|how|where|what|can you|i want to|please (open|take))\b/i.test(m.trim())
  && !/\b(new|create|set ?up|levy|register|book|raise|lodge|issue|run)\b/i.test(m);

export function StaffAssistant({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [msgs, setMsgs] = useState<Msg[]>([{ who: 'bot', text: 'Hello. Tell me what you want to do, for example "set up a new property at 12 Smith St", "add a hall hire fee of $85", "create a new venue called Riverside Hall" or "how do I levy the rates". I will take you to the right screen, show you the steps, and fill in the form for you to check. Once a form is open, just tell me the details, for example "name is Rex, breed is Kelpie". You always press Save yourself.' }]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const lastAsk = useRef('');
  const scroll = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (open) setTimeout(() => input.current?.focus(), 50); }, [open]);
  useEffect(() => { scroll.current?.scrollTo({ top: scroll.current.scrollHeight }); }, [msgs]);
  const say = (m: Msg) => setMsgs((x) => [...x, m]);

  const fill = async (message: string) => {
    const fields = collectFields();
    if (!fields.length) { say({ who: 'bot', text: 'I cannot see a form to fill on this screen yet. Open the form (for example press + New), then press "Fill in the form".' }); return; }
    try {
      const r = await api.staffAssistFill({ message, fields: fields.map(({ el, ...f }) => f) });
      const done: string[] = [];
      for (const f of fields) { const v = r.values[f.id]; if (v != null && setValue(f.el, v)) done.push(f.label); }
      say({ who: 'bot', filled: done, text: done.length
        ? `I filled ${done.length} box${done.length === 1 ? '' : 'es'} (highlighted). Please check them, complete anything else, then press Save yourself.`
        : 'I could not find values for this form in what you said. Tell me the details, for example "name is Riverside Hall, capacity is 120", and I will fill them in.' });
    } catch (e: any) { say({ who: 'bot', text: e?.message || 'The form could not be filled just now.' }); }
  };

  const go = async (screen: Screen, plan: Plan, message: string) => {
    screen.open();
    if (plan.caution || plan.intent !== 'create') return;
    await sleep(1400);
    if (!pressNew()) return;
    await sleep(1000);
    if (plan.prefill) { applyPrefill(plan.prefill); return; }
    /* Build 46 (X3): the details read from a pasted email, not the whole email. */
    await fill(plan.fillText || message);
  };
  /* The permit type and the customer the officer named (25). The type is chosen;
     the customer is typed into the search so the officer picks the right one. */
  const applyPrefill = (pf: { permitType: string | null; customer: string | null }) => {
    const fields = collectFields();
    const done: string[] = [];
    const typeBox = fields.find((f) => /^permit type/i.test(f.label));
    if (pf.permitType && typeBox && setValue(typeBox.el, pf.permitType)) done.push(typeBox.label);
    const custBox = fields.find((f) => /search customers/i.test(f.label));
    if (pf.customer && custBox && setValue(custBox.el, pf.customer)) done.push(custBox.label);
    say({ who: 'bot', filled: done, text: done.length
      ? `${pf.permitType && typeBox ? `I chose ${pf.permitType}. ` : ''}${pf.customer && custBox ? `I searched for ${pf.customer}: pick them from the list. ` : ''}Then answer the questions for this permit and press Lodge permit yourself.`
      : 'The form is open. Choose the permit type and the applicant, then press Lodge permit yourself.' });
  };

  const send = async (said?: string) => {
    const message = String(said ?? text).trim(); if (!message || busy) return;
    lastAsk.current = message; setText(''); setBusy(true); say({ who: 'me', text: message });
    // Details for a form that is already open go into that form, not to a new screen.
    if (formIsOpen() && looksLikeDetails(message)) {
      try { await fill(message); } finally { setBusy(false); }
      return;
    }
    try {
      const screens = [...registry.values()].map(({ key, label, section }) => ({ key, label, section }));
      const plan = await api.staffAssistPlan({ message, screens });
      say({ who: 'bot', text: plan.reply, plan });
      const s = plan.screenKey ? registry.get(plan.screenKey) : null;
      if (s) await go(s, plan, message);
    } catch (e: any) { say({ who: 'bot', text: e?.message || 'I could not answer just now.' }); }
    finally { setBusy(false); }
  };

  if (!open) return null;
  // Drawn on the page body, so no screen header, drawer or sticky bar can sit on
  // top of it, and it floats beside the menu, clear of the form it is filling.
  return createPortal(
    <aside className="lg-assist" role="complementary" aria-label="Ask iConcierge" data-lg-assistant="">
      <header className="lg-assist__head">
        <span className="lg-fw-700">Ask iConcierge</span>
        <button type="button" className="lg-assist__close" onClick={onClose} aria-label="Close Ask iConcierge" title="Close">×</button>
      </header>
      <div className="lg-assist__log" ref={scroll} aria-live="polite">
        {msgs.map((m, i) => (
          <div key={i} className={`lg-assist__msg lg-assist__msg--${m.who}`}>
            <div>{m.text}</div>
            {m.plan?.caution && <div className="lg-assist__caution" role="note">{m.plan.caution}</div>}
            {m.plan && m.plan.steps.length > 0 && <ol className="lg-assist__steps">{m.plan.steps.map((s, j) => <li key={j}>{s}</li>)}</ol>}
            {/* A walkthrough: the stages of a whole process, in order (12 November). */}
            {m.plan?.stages && m.plan.stages.length > 0 && (
              <ol className="lg-assist__stages">
                {m.plan.stages.map((st, j) => (
                  <li key={j} className="lg-assist__stage">
                    <div className="lg-fw-700">{st.title}</div>
                    <ul className="lg-assist__steps">{st.steps.map((x, k) => <li key={k}>{x}</li>)}</ul>
                    {st.screenKey && registry.get(st.screenKey)
                      ? <button type="button" className="lg-btn--ghost lg-assist__act" onClick={() => registry.get(st.screenKey!)?.open()}>Open {st.screenLabel}</button>
                      : <span className="lg-fs-sm lg-text-muted">That screen is not in your menu.</span>}
                  </li>
                ))}
              </ol>
            )}
            {m.plan?.screenKey && registry.get(m.plan.screenKey) && (
              <div className="lg-assist__acts">
                <button type="button" className="lg-btn lg-assist__act" onClick={() => registry.get(m.plan!.screenKey!)?.open()}>Open {m.plan.screenLabel}</button>
                <button type="button" className="lg-btn--ghost lg-assist__act" onClick={() => fill(lastAsk.current)}>Fill in the form</button>
              </div>
            )}
            {m.plan && m.plan.alternatives.length > 0 && (
              <div className="lg-assist__alts"><span className="lg-text-muted lg-fs-sm">Or: </span>
                {m.plan.alternatives.map((a) => <button key={a.key} type="button" className="lg-assist__alt" onClick={() => registry.get(a.key)?.open()}>{a.label}</button>)}
              </div>
            )}
            {m.filled && m.filled.length > 0 && <div className="lg-fs-sm lg-text-muted">Filled: {m.filled.join(', ')}</div>}
          </div>
        ))}
        {busy && <div className="lg-assist__msg lg-assist__msg--bot lg-text-muted">Working it out…</div>}
      </div>
      <div className="lg-assist__chips">
        {['Set up a new property', 'Add a new fee', 'Create a new venue', 'Levy the rates', 'Walk me through an order to payment', 'Walk me through a timesheet to a pay run'].map((c) => (
          <button key={c} type="button" className="lg-assist__chip" onClick={() => send(c)}>{c}</button>
        ))}
      </div>
      <form className="lg-assist__form" onSubmit={(e) => { e.preventDefault(); send(); }}>
        <textarea ref={input} className="lg-input lg-m-0 lg-assist__input" rows={2} value={text} aria-label="What do you want to do?" placeholder="What do you want to do?"
          onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }} />
        <button type="submit" className="lg-btn" title={busy ? 'Working on the last request.' : undefined} disabled={busy === true}>Ask</button>
      </form>
    </aside>,
    document.body,
  );
}
