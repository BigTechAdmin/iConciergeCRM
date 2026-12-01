import { useEffect, useRef, useState } from 'react';
import { Lead } from './ScreenTabs';
import { messaging } from './api';
import { useFlash } from './ui';
import { DataGrid, GridCol } from './DataGrid';
import { useConfirm } from './Dialog';
import './styles/screens/batch1.css';

/* =============================================================================
 * MESSAGE TEMPLATES - what the council's own notices say.
 *
 * ============================ WHY IT LOOKS LIKE THIS =========================
 *
 * A staff member never sees markup. They pick an event, write a heading and
 * some paragraphs, choose which details to list, and watch the email appear
 * beside them as they type. The product does the layout, because the layout has
 * to survive Outlook, dark mode and a phone in daylight, and that is not a
 * judgement to hand to somebody who wanted to change a sentence.
 *
 * Three things on this screen exist because of specific failures:
 *
 *   the PREVIEW is rendered by the SERVER, by the same method that sends. A
 *   preview drawn by a second implementation in the browser is a preview that
 *   agrees with the email until the day it does not, and the day it does not is
 *   the day somebody's wording goes out looking wrong.
 *
 *   the MERGE FIELD list is the one the send path supplies, read from the
 *   catalogue rather than written into this file. The existing document
 *   templates keep their field list in a hardcoded array in the screen and their
 *   values in a hardcoded function in the service: two lists, free to drift, and
 *   when they do the screen offers a field that resolves to nothing.
 *
 *   UNKNOWN FIELDS are named at edit time. {{collectionDate}} in a service
 *   request template is not an error the database can catch and not something a
 *   preview makes obvious - it simply resolves to nothing, and a council finds
 *   out when a resident asks what the blank line was for.
 * ===========================================================================*/

type Ev = any;

const BLOCK_LABEL: Record<string, string> = {
  banner: 'Coloured band at the top',
  heading: 'Heading',
  paragraph: 'Paragraph',
  list: 'Bullet list',
  details: 'Details table',
  note: 'Small print at the bottom',
};

/** A starting point for a council that has not written this one yet. Blocks
 *  rather than prose, so "write our own wording" starts from something
 *  sensible instead of an empty box. */
function starter(ev: Ev): any[] {
  const fields: string[] = (ev.fields || []).map((f: any) => f.field);
  const has = (f: string) => fields.includes(f);
  const rows: any[] = [];
  if (has('reference')) rows.push({ label: 'Reference', value: '{{reference}}' });
  if (has('status')) rows.push({ label: 'Status', value: '{{status}}' });
  if (has('collectionDate')) rows.push({ label: 'Collection', value: '{{collectionDate}}' });
  if (has('startsAt')) rows.push({ label: 'When', value: '{{startsAt}}' });
  if (has('location')) rows.push({ label: 'Where', value: '{{location}}' });
  if (has('address')) rows.push({ label: 'Address', value: '{{address}}' });
  return [
    { type: 'banner', title: ev.name, eyebrow: '' },
    { type: 'paragraph', text: 'Hi {{customerName}},' },
    { type: 'paragraph', text: '' },
    ...(rows.length ? [{ type: 'details', rows }] : []),
    { type: 'note', text: 'Please do not reply to this automated message.' },
  ];
}

export function MessageTemplates({ onEditLetterhead }: { onEditLetterhead?: () => void } = {}) {
  const [events, setEvents] = useState<Ev[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash('lg-flash--inset');
  const [editing, setEditing] = useState<any | null>(null);
  const { ask, node: confirmNode } = useConfirm();

  const load = async () => {
    /* The catalogue is emptied on a failure. A refused read that left the last
       good list on screen would offer a council rows to edit that the server
       has just declined to talk about, and a save against one of them fails at
       the end rather than at the start. */
    try { setEvents(await messaging.events()); setErr(null); }
    catch (e: any) { setEvents([]); setErr(e?.message || String(e)); }
  };
  useEffect(() => { load(); }, []);

  async function open(ev: Ev) {
    setErr(null);
    try {
      if (ev.template_id) {
        const t = await messaging.template(ev.template_id);
        setEditing({
          ev, id: t.id, name: t.name || ev.name, subject: t.subject || '',
          blocks: Array.isArray(t.blocks) ? t.blocks : [], shortText: t.short_text || '',
          notes: t.notes || '', isActive: t.is_active !== false,
        });
      } else {
        setEditing({
          ev, id: null, name: ev.name, subject: `${ev.name} - {{reference}}`.replace(' - {{reference}}', (ev.fields || []).some((f: any) => f.field === 'reference') ? ' {{reference}}' : ''),
          blocks: starter(ev), shortText: '', notes: '', isActive: true,
        });
      }
    } catch (e: any) { setErr(e?.message || String(e)); }
  }

  async function removeTemplate(ev: Ev) {
    if (!ev.template_id) return;
    if (await ask({
      title: `Delete your wording for "${ev.name}"?`,
      consequence: 'Your heading, paragraphs and chosen details are deleted, and from the next one onwards this notice goes out in the wording built into the product. The notice is never left with nothing to say, but what you wrote is not kept and would have to be written again.',
      confirmLabel: 'Delete the wording',
      danger: true,
    }) === null) return;
    try { await messaging.remove(ev.template_id); await load(); setFlash('Wording deleted. This notice now uses the built-in wording.'); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }

  const cols: GridCol[] = [
    { key: 'name', label: 'When this is sent', render: (r: Ev) => (
        <div>
          <div className="lg-fw-600">{r.name}</div>
          <div className="lg-fs-sm lg-text-muted lg-mt-1">{r.description}</div>
        </div>
      ) },
    { key: 'module_code', label: 'Module', width: 150, render: (r: Ev) => String(r.module_code || '').replace(/_/g, ' ') },
    {
      key: 'template_id', label: 'Wording', width: 210,
      value: (r: Ev) => (r.template_id ? 'Your own wording' : 'Built-in wording'),
      render: (r: Ev) => r.template_id
        ? <span className="lg-fw-600 lg-message-templates__text-green-750">Your own wording</span>
        : <span className="lg-text-muted">Built-in wording</span>,
    },
  ];

  const actions = [
    { label: 'Edit wording', onClick: (r: Ev) => open(r) },
    { label: 'Delete wording', onClick: (r: Ev) => removeTemplate(r), hide: (r: Ev) => !r.template_id },
  ];

  if (editing) {
    return <Editor
      state={editing}
      onEditLetterhead={onEditLetterhead}
      onCancel={() => setEditing(null)}
      onSaved={async (msg: string) => { setEditing(null); await load(); setFlash(msg); }}
    />;
  }

  return (
    <div>
      {confirmNode}
      {/* ============ WHY THERE IS NO "ADD A NOTICE" BUTTON =================
          This list is not a list of things a council writes. It is the list of
          MOMENTS the system reaches, each of which already passes its own merge
          values to whatever wording is found — so a council writes the words
          for a moment, and cannot invent a moment that nothing performs.

          An "add" button here would produce exactly one outcome: a staff member
          composes a notice, saves it, previews it, and never learns that no
          resident will ever receive it, because nothing in the code sends it.
          That is worse than the button being absent. The catalogue grows when
          the wiring grows, which is a change to the product, not a setting.

          What a council genuinely wants when it looks for that button is
          usually one of two other things, and both exist. So the screen names
          them, here, rather than leaving somebody hunting for a control that
          should not exist. An absence with no explanation reads as a missing
          feature every time. */}
      <Lead tone="plain" className="lg-message-templates__lead-i1">
        Every notice your council sends a resident, and what it says. Leave one alone and it keeps the
        wording built into the product, which is what happens today. Write your own and that is what goes out
        from the next one onwards. Deleting your wording puts the built-in wording back, so a notice is never
        left with nothing to say.
        <div className="lg-mt-2">
          <b>This list cannot be added to, and that is deliberate.</b> Each row is a moment the system actually
          reaches and passes its own details to. A row nobody's code sends would let you write wording that no
          resident ever receives. To tell residents something that is not one of these moments, send it from{' '}
          <b className="lg-text-brand">Notifications</b>, where you choose who gets it and they choose whether to
          be told. To change the logo above and the contact details below every one of these, use the{' '}
          <b className="lg-text-brand">Letterhead</b> tab.
        </div>
      </Lead>
      {flashRegion}
      {err && <div className="lg-err lg-message-templates__box-spaced" role="alert">{err}</div>}
      <div className="lg-message-templates__box-padded">
        <DataGrid gridId="message_templates" columns={cols} rows={events} actions={actions} error={err}
          onRowClick={(r: Ev) => open(r)}
          empty="No notifiable events are configured." />
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------------------
 * THE EDITOR
 * ------------------------------------------------------------------------- */
function Editor({ state, onCancel, onSaved, onEditLetterhead }: { state: any; onCancel: () => void; onSaved: (m: string) => void; onEditLetterhead?: () => void }) {
  const ev = state.ev;
  const [subject, setSubject] = useState<string>(state.subject);
  const [blocks, setBlocks] = useState<any[]>(state.blocks);
  const [shortText, setShortText] = useState<string>(state.shortText);
  const [name, setName] = useState<string>(state.name);
  const [notes, setNotes] = useState<string>(state.notes);
  const [preview, setPreview] = useState<any | null>(null);
  /* Which way the preview is drawn. Not a display option: it is the difference
     between what this notice looks like usually and what it looks like on a
     refusal with no typed reason, and only one of the two is a thing a council
     can see any other way. */
  const [blankOptional, setBlankOptional] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [testTo, setTestTo] = useState('');
  const [testMsg, setTestMsg] = useState<string | null>(null);
  /** Which field the merge-field buttons insert into. Without this, clicking a
   *  field while the cursor was in the subject line appended it to whichever
   *  paragraph happened to be last, which is maddening rather than merely wrong. */
  const focus = useRef<{ set: (v: string) => void; get: () => string } | null>(null);

  const fields: any[] = ev.fields || [];

  /* The preview is debounced rather than fired on every keystroke: it is a
     server round trip that renders a whole email, and a council writing a
     paragraph should not generate forty of them. */
  useEffect(() => {
    const t = setTimeout(async () => {
      try {
        const p = await messaging.preview({ eventKey: ev.key, subject, blocks, shortText, blankOptional });
        setPreview(p); setErr(null);
      } catch (e: any) { setErr(e?.message || String(e)); }
    }, 450);
    return () => clearTimeout(t);
  }, [ev.key, subject, JSON.stringify(blocks), shortText, blankOptional]);

  const unknown: string[] = preview?.unknownFields || [];

  function setBlock(i: number, patch: any) {
    setBlocks((bs) => bs.map((b, n) => (n === i ? { ...b, ...patch } : b)));
  }
  function addBlock(type: string) {
    const b: any = type === 'list' ? { type, items: [''] }
      : type === 'details' ? { type, rows: [{ label: '', value: '' }] }
      : type === 'banner' ? { type, title: ev.name, eyebrow: '' }
      : { type, text: '' };
    setBlocks((bs) => [...bs, b]);
  }
  function move(i: number, by: number) {
    setBlocks((bs) => {
      const n = i + by;
      if (n < 0 || n >= bs.length) return bs;
      const out = bs.slice(); const [x] = out.splice(i, 1); out.splice(n, 0, x); return out;
    });
  }
  function insertField(f: string) {
    const target = focus.current;
    if (!target) { setErr('Click into the box you want the field to go in first.'); return; }
    setErr(null);
    target.set(`${target.get()}{{${f}}}`);
  }

  async function save() {
    setBusy(true); setErr(null);
    try {
      await messaging.save({ id: state.id, eventKey: ev.key, name, subject, blocks, shortText, notes });
      onSaved('Wording saved. Notices for this event use it from now on.');
    } catch (e: any) { setErr(e?.message || String(e)); } finally { setBusy(false); }
  }

  async function sendTest() {
    setTestMsg(null); setErr(null);
    try {
      const r = await messaging.test({ to: testTo, eventKey: ev.key, subject, blocks, shortText });
      setTestMsg(r.withheld
        ? 'Held back: this is a test environment, so nothing was actually sent. The message is on the withheld list.'
        : r.sent ? `Sent to ${testTo}.` : `Not sent: ${r.reason || 'the council email account is not set up.'}`);
    } catch (e: any) { setErr(e?.message || String(e)); }
  }


  return (
    <div className="lg-p-4">
      <div className="lg-flex lg-justify-between lg-items-start lg-gap-4 lg-mb-3">
        <div>
          <div className="lg-fs-lg lg-fw-700 lg-text-ink">{ev.name}</div>
          <div className="lg-fs-md lg-text-muted lg-mt-1 lg-message-templates__box-max-w620">{ev.description}</div>
        </div>
        <div className="lg-flex lg-gap-2">
          <button className="lg-btn--ghost" onClick={onCancel}>Back</button>
          <button className="lg-btn" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save wording'}</button>
        </div>
      </div>

      {err && <div className="lg-err" role="alert">{err}</div>}
      {unknown.length > 0 && (
        <div className="lg-fs-md lg-mb-3 lg-message-templates__box-bg-grey-50-2-bordered" role="alert">
          {unknown.length === 1 ? 'This field is not available on this event and will come out blank: ' : 'These fields are not available on this event and will come out blank: '}
          <b>{unknown.map((f) => `{{${f}}}`).join(', ')}</b>. Use one from the list on the right.
        </div>
      )}

      <div className="lg-flex lg-gap-4 lg-items-start lg-wrap">
        {/* ---- the blocks ---- */}
        <div className="lg-message-templates__div-i2">
          <label className="lg-label">Subject line</label>
          <input className="lg-input lg-message-templates__input-spaced" value={subject}
            onChange={(e) => setSubject(e.target.value)}
            onFocus={() => { focus.current = { set: setSubject, get: () => subject }; }}
            placeholder="What the resident sees in their inbox" />

          <div className="lg-mt-4 lg-fs-sm lg-fw-700 lg-text-ink">THE EMAIL</div>
          {blocks.map((b, i) => (
            <div key={i} className="lg-p-3 lg-mt-2 lg-message-templates__box-bg-white-bordered">
              <div className="lg-flex lg-justify-between lg-items-center lg-mb-2">
                <span className="lg-fs-sm lg-fw-700 lg-text-muted lg-uppercase lg-message-templates__text-tracked">
                  {BLOCK_LABEL[b.type] || b.type}
                </span>
                <span className="lg-flex lg-gap-1">
                  <button className="lg-btn--sm lg-message-templates__btn-padded" aria-label="Move up" onClick={() => move(i, -1)}>↑</button>
                  <button className="lg-btn--sm lg-message-templates__btn-padded" aria-label="Move down" onClick={() => move(i, 1)}>↓</button>
                  <button className="lg-btn--sm lg-message-templates__btn-padded" onClick={() => setBlocks((bs) => bs.filter((_, n) => n !== i))}>Remove</button>
                </span>
              </div>

              {b.type === 'banner' && (
                <>
                  <input className="lg-mb-2 lg-input lg-message-templates__input-spaced" value={b.eyebrow || ''} placeholder="Small label above the title (optional)"
                    onChange={(e) => setBlock(i, { eyebrow: e.target.value })}
                    onFocus={() => { focus.current = { set: (v) => setBlock(i, { eyebrow: v }), get: () => blocks[i].eyebrow || '' }; }} />
                  <input className="lg-input lg-message-templates__input-spaced" value={b.title || ''} placeholder="Title in the coloured band"
                    onChange={(e) => setBlock(i, { title: e.target.value })}
                    onFocus={() => { focus.current = { set: (v) => setBlock(i, { title: v }), get: () => blocks[i].title || '' }; }} />
                </>
              )}

              {(b.type === 'heading' || b.type === 'paragraph' || b.type === 'note') && (
                <textarea className={`lg-input lg-message-templates__textarea-inherit-font-spaced ${(b.type === 'paragraph') ? 'lg-message-templates__textarea-i3--v1a' : 'lg-message-templates__textarea-i3--v1b'}`}
                  value={b.text || ''} placeholder={b.type === 'note' ? 'e.g. Please do not reply to this automated message.' : 'Type the words the resident reads'}
                  onChange={(e) => setBlock(i, { text: e.target.value })}
                  onFocus={() => { focus.current = { set: (v) => setBlock(i, { text: v }), get: () => blocks[i].text || '' }; }} />
              )}

              {b.type === 'list' && (
                <>
                  {(b.items || []).map((it: string, n: number) => (
                    <div key={n} className="lg-flex lg-gap-2 lg-mb-1">
                      <input className="lg-input lg-message-templates__input-spaced" value={it} placeholder="One point"
                        onChange={(e) => setBlock(i, { items: b.items.map((x: string, m: number) => (m === n ? e.target.value : x)) })}
                        onFocus={() => { focus.current = { set: (v) => setBlock(i, { items: blocks[i].items.map((x: string, m: number) => (m === n ? v : x)) }), get: () => blocks[i].items[n] || '' }; }} />
                      <button className="lg-btn--sm" onClick={() => setBlock(i, { items: b.items.filter((_: any, m: number) => m !== n) })}>-</button>
                    </div>
                  ))}
                  <button className="lg-btn--sm" onClick={() => setBlock(i, { items: [...(b.items || []), ''] })}>Add a point</button>
                </>
              )}

              {b.type === 'details' && (
                <>
                  <div className="lg-hint lg-mb-2" >
                    A row whose value comes out blank is left off the email entirely, so "Collection:" is never
                    followed by nothing.
                  </div>
                  {(b.rows || []).map((r: any, n: number) => (
                    <div key={n} className="lg-flex lg-gap-2 lg-mb-1">
                      <input className="lg-flex-1 lg-input lg-message-templates__input-spaced" value={r.label || ''} placeholder="Label"
                        onChange={(e) => setBlock(i, { rows: b.rows.map((x: any, m: number) => (m === n ? { ...x, label: e.target.value } : x)) })}
                        onFocus={() => { focus.current = { set: (v) => setBlock(i, { rows: blocks[i].rows.map((x: any, m: number) => (m === n ? { ...x, label: v } : x)) }), get: () => blocks[i].rows[n].label || '' }; }} />
                      <input className="lg-flex-2 lg-input lg-message-templates__input-spaced" value={r.value || ''} placeholder="{{reference}}"
                        onChange={(e) => setBlock(i, { rows: b.rows.map((x: any, m: number) => (m === n ? { ...x, value: e.target.value } : x)) })}
                        onFocus={() => { focus.current = { set: (v) => setBlock(i, { rows: blocks[i].rows.map((x: any, m: number) => (m === n ? { ...x, value: v } : x)) }), get: () => blocks[i].rows[n].value || '' }; }} />
                      <button className="lg-btn--sm" onClick={() => setBlock(i, { rows: b.rows.filter((_: any, m: number) => m !== n) })}>-</button>
                    </div>
                  ))}
                  <button className="lg-btn--sm" onClick={() => setBlock(i, { rows: [...(b.rows || []), { label: '', value: '' }] })}>Add a row</button>
                </>
              )}
            </div>
          ))}

          <div className="lg-mt-3 lg-flex lg-gap-2 lg-wrap">
            {(['heading', 'paragraph', 'list', 'details', 'note', 'banner'] as const).map((t) => (
              <button key={t} className="lg-btn--sm" onClick={() => addBlock(t)}>+ {BLOCK_LABEL[t]}</button>
            ))}
          </div>

          <div className="lg-mt-5">
            <label className="lg-label">One line for a text message and a phone lock screen</label>
            <input className="lg-input lg-message-templates__input-spaced" value={shortText}
              onChange={(e) => setShortText(e.target.value)}
              onFocus={() => { focus.current = { set: setShortText, get: () => shortText }; }}
              placeholder="Leave empty to use the notice's own short wording" />
            <div className="lg-hint">
              The same event can reach a resident as an email, a text and a push notification at once. The email
              is the long form above; this is the short one. Left empty, the product's own short wording is used.
            </div>
          </div>

          <div className="lg-mt-5">
            <label className="lg-label">Name this wording (for your own list)</label>
            <input className="lg-input lg-message-templates__input-spaced" value={name} onChange={(e) => setName(e.target.value)} />
            <label className="lg-label lg-mt-3" >Notes (why it says what it says)</label>
            <input className="lg-input lg-message-templates__input-spaced" value={notes} onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g. Wording agreed with the Customer Experience team, 12 March" />
          </div>
        </div>

        {/* ---- the fields, and the preview ---- */}
        <div className="lg-message-templates__div-i4">
          <div className="lg-fs-sm lg-fw-700 lg-text-ink lg-mb-2">FIELDS YOU CAN USE</div>
          <div className="lg-hint lg-mb-2" >
            Click into a box above, then click a field to drop it in. These are the fields this particular
            event supplies - nothing else will fill in.
          </div>
          <div className="lg-flex lg-wrap lg-gap-1 lg-mb-4">
            {fields.map((f) => {
              /* A field the code does not always supply is marked here, where the
                 author is choosing it, rather than explained somewhere they would
                 have to go and look. The dot is not decoration: the title carries
                 the sentence saying WHEN it is blank, written per field, and the
                 list below repeats them so nobody has to hover to find out. */
              const sometimes = f.always_present === false;
              return (
                <button key={`${f.event_key || 'all'}.${f.field}`}
                  className={`lg-btn--sm lg-fs-sm lg-message-templates__btn-padded ${((sometimes)) ? 'lg-message-templates__button-i5--v1a' : ''}`}
                  title={[f.example ? `Example: ${f.example}` : null,
                          sometimes ? `Not always filled in. ${f.blank_when || ''}`.trim() : null]
                          .filter(Boolean).join('\n')}
                  onClick={() => insertField(f.field)}>
                  {f.label}{sometimes ? ' °' : ''}
                </button>
              );
            })}
          </div>

          {/* The whole point of the mark, spelled out. A dashed border and a
              degree sign tell somebody that something is different; this tells
              them what, and what to do about it. */}
          {(preview?.optionalFields || []).length > 0 && (
            <div className="lg-hint lg-mb-4 lg-pl-2 lg-message-templates__box-rule-left">
              <div className="lg-fw-700 lg-text-ink lg-mb-1">
                These fields are not always filled in
              </div>
              <div className="lg-mb-2">
                They are marked ° above. The product supplies them when it has them, and sends the
                notice without them when it does not, so write a sentence that still reads when one is
                missing. Use the switch below the preview to see it.
              </div>
              <ul className="lg-m-0 lg-pl-5">
                {(preview.optionalFields || []).map((f: any) => (
                  <li key={f.field} className="lg-mb-1">
                    <b>{f.label}</b> — {f.blankWhen}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="lg-fs-sm lg-fw-700 lg-text-ink lg-mb-2">WHAT THE RESIDENT GETS</div>
          <div className="lg-hint lg-mb-2" >
            Drawn by the same code that sends the real thing, using example values for this event.
          </div>
          {(preview?.optionalFields || []).length > 0 && (
            <label className="lg-flex lg-items-start lg-gap-2 lg-mb-2 lg-pointer">
              <input type="checkbox" checked={blankOptional} onChange={(e) => setBlankOptional(e.target.checked)}
                className="lg-mt-1" />
              <span className="lg-fs-md lg-text-muted lg-message-templates__text-lh1_5">
                Show it with the fields that are not always filled in left <b>empty</b>. This is what a
                resident receives on the day the council has nothing to put in them, and it is the version
                worth reading twice.
              </span>
            </label>
          )}
          <div className="lg-message-templates__box-bg-white-bordered-2">
            <div className="lg-fs-md lg-message-templates__box-rule-bottom-padded">
              <span className="lg-text-muted">Subject: </span><b>{preview?.subject || '…'}</b>
            </div>
            <iframe title="Email preview" sandbox="" srcDoc={preview?.html || ''}
              className="lg-w-full lg-message-templates__frame-h460-bg-white" />
          </div>

          {/* ================= WHERE THE TOP AND THE BOTTOM COME FROM ========
              The logo above the message and the council's contact details
              below it are NOT part of this template, on purpose: they belong to
              every email the council sends, and somebody rewriting a waste
              booking notice should not be able to change the council's phone
              number. But that reasoning is invisible from in here. Looking at
              this preview, the header and the footer simply appear to be
              something you cannot edit, and the tab that owns them is one word
              on a strip at the top of the screen with nothing connecting it to
              what you are looking at.

              So the preview says so, immediately under itself, and the sentence
              is also the way there. A cross-reference somebody has to go and
              find is a cross-reference that does not exist. */}
          <div className="lg-flex lg-gap-3 lg-items-start lg-mt-3 lg-message-templates__box-bg-brand-wash-bordered">
            <div className="lg-flex-1 lg-fs-md lg-text-muted lg-message-templates__box-lh1_55">
              The logo at the top and your contact details at the bottom are not part of this notice. They are your
              <b className="lg-text-ink"> letterhead</b>, and they are the same on every email your council sends, so
              they are set once rather than on each template.
            </div>
            {onEditLetterhead && (
              <button className="lg-btn--sm lg-nowrap" onClick={onEditLetterhead}>
                Edit the letterhead
              </button>
            )}
          </div>
          {preview?.shortText && (
            <div className="lg-mt-3 lg-fs-md">
              <span className="lg-text-muted">Text message and lock screen: </span>{preview.shortText}
            </div>
          )}

          <div className="lg-mt-5">
            <label className="lg-label">Send this to yourself to check it</label>
            <div className="lg-flex lg-gap-2">
              <input className="lg-input lg-message-templates__input-spaced" value={testTo} onChange={(e) => setTestTo(e.target.value)} placeholder="you@council.nsw.gov.au" />
              <button className="lg-btn--ghost" onClick={sendTest}>Send test</button>
            </div>
            {testMsg && <div className="lg-hint lg-mt-2" role="status">{testMsg}</div>}
          </div>
        </div>
      </div>
    </div>
  );
}
