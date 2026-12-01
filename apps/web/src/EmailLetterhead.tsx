import { useEffect, useRef, useState } from 'react';
import { Lead } from './ScreenTabs';
import { api, messaging } from './api';
import { useFlash } from './ui';
import './styles/screens/batch6.css';

/* =============================================================================
 * THE COUNCIL'S LETTERHEAD - the crest at the top of every email it sends, and
 * the contact details at the bottom.
 *
 * ================== WHY IT IS HERE AND NOT ON EACH TEMPLATE ==================
 *
 * A staff member writing the wording of a waste booking notice should not be
 * able to change the council's phone number, and should not have to retype it
 * either. The blocks on the tab beside this one are what ONE notice says; this
 * is what EVERY notice looks like. Set once, and it reaches the resident
 * notices, the certificates, the letters, the receipts and the knowledge base
 * articles, because all of them already render through the same wrapper.
 *
 * ========================== THE CREST IS NOT A LINK ==========================
 *
 * The logo is EMBEDDED in each message rather than linked from a URL. That is
 * not a preference. This product is never reachable from the internet, so an
 * <img src="http://localhost:3000/..."> would be a broken image for every
 * resident. And an externally hosted image is a read receipt whether or not
 * anybody meant it to be: the fetch tells the host who opened the email and
 * when. A council notice has no business doing that.
 *
 * The consequence worth stating on the screen: the crest is the SAME logo the
 * council uploaded for its sign-in page, so there is no second image to keep in
 * step, and no council ever uploads its logo twice.
 * ===========================================================================*/

const HEADERS = [
  { v: 'band', label: 'The coloured band', hint: 'Your colour across the top with the subject of the notice on it. What every email looks like today.' },
  { v: 'logo', label: 'Your logo, then the band', hint: 'Your crest on white above the band. Most councils want this.' },
  { v: 'none', label: 'Neither', hint: 'A plain white card. For a council whose crest does not read at email size and would rather have nothing than something wrong.' },
] as const;

export function EmailLetterhead() {
  const [f, setF] = useState<any | null>(null);
  const [brand, setBrand] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  /* `loadErr` is the failure of the INITIAL load and nothing else: the screen
     returns the "Loading…" placeholder until `f` arrives, so that message has
     to survive outside the flash region, which is not in the tree yet. Every
     other message on this screen goes through the shared flash. */
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash();
  const [preview, setPreview] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);


  const load = async () => {
    try {
      const [lh, b] = await Promise.all([messaging.letterhead(), api.councilBrand()]);
      setF(lh); setBrand(b); setLoadErr(null);
    } catch (e: any) { setLoadErr(e?.message || String(e)); }
  };
  useEffect(() => { load(); }, []);

  /* The preview is the REAL renderer, asked for a sample notice. Drawing a
     mock-up of a letterhead in the browser would be a second implementation
     that agrees with the email until the day it stops. */
  useEffect(() => {
    if (!f) return;
    const t = setTimeout(async () => {
      try {
        const p = await messaging.preview({
          eventKey: 'service_request.raised',
          subject: 'We have your {{typeName}} report — {{reference}}',
          blocks: [
            { type: 'paragraph', text: 'Hi {{customerName}}, we have your report and it is with the right team.' },
            { type: 'details', rows: [{ label: 'Reference', value: '{{reference}}' }, { label: 'Location', value: '{{location}}' }] },
            { type: 'note', text: 'This is how your letterhead will look on every email.' },
          ],
        });
        setPreview(p.html);
      } catch { /* the settings are the screen; the preview is a nicety */ }
    }, 400);
    return () => clearTimeout(t);
  }, [f && JSON.stringify(f)]);

  async function save() {
    setBusy(true); setFlash(null);
    try { setF(await messaging.saveLetterhead(f)); setFlash('Letterhead saved. Every email from now on carries it.'); }
    catch (e: any) { setFlash(e?.message || String(e), 'fail'); } finally { setBusy(false); }
  }

  async function uploadLogo(file: File) {
    setFlash(null);
    try {
      const b64 = await new Promise<string>((res, rej) => {
        const r = new FileReader();
        r.onload = () => res(String(r.result).split(',')[1] || '');
        r.onerror = rej; r.readAsDataURL(file);
      });
      await api.uploadCouncilLogo({ fileName: file.name, dataBase64: b64 });
      await load();
      setFlash('Logo uploaded. It is used here, on the sign-in page and on printed notices.');
    } catch (e: any) { setFlash(e?.message || String(e), 'fail'); }
  }

  if (!f) {
    return <div className="lg-p-4 lg-text-muted">{loadErr ? <span role="alert" className="lg-email-letterhead__text">{loadErr}</span> : 'Loading…'}</div>;
  }

  const set = (k: string, v: any) => setF((x: any) => ({ ...x, [k]: v }));
  const setLink = (i: number, v: any) =>
    setF((x: any) => ({ ...x, footerLinks: (x.footerLinks ?? []).map((l: any, k: number) => (k === i ? v : l)) }));
  const logoFile = brand?.logoFile || null;

  return (
    <div className="lg-p-4">
      {flashRegion}
      {loadErr && <div className="lg-err" role="alert">{loadErr}</div>}

      <Lead tone="plain" className="lg-email-letterhead__lead-i1">
        What sits above and below <b>every</b> email your council sends: the notices on the tab beside this
        one, certificates, letters, receipts and knowledge base articles. Set it once here rather than on each
        template, so somebody editing the wording of a waste booking cannot change your phone number and does
        not have to retype it either.
      </Lead>

      <div className="lg-flex lg-gap-5 lg-items-start lg-wrap">
        <div className="lg-email-letterhead__col lg-email-letterhead__div-i2">

          {/* ---- the top ---- */}
          <div className="lg-fs-sm lg-fw-700 lg-text-ink lg-mb-2">THE TOP OF THE EMAIL</div>
          {HEADERS.map((h) => (
            <label key={h.v} className="lg-flex lg-gap-2 lg-items-start lg-pointer lg-email-letterhead__label">
              <input type="radio" name="lh-header" checked={f.headerStyle === h.v} className="lg-mt-1"
                     onChange={() => set('headerStyle', h.v)} />
              <span>
                <span className="lg-fw-600 lg-fs-base">{h.label}</span>
                <span className="lg-block lg-fs-sm lg-text-muted lg-email-letterhead__text-2">{h.hint}</span>
              </span>
            </label>
          ))}

          {f.headerStyle === 'logo' && (
            <div className="lg-p-3 lg-mt-2 lg-email-letterhead__card">
              {logoFile ? (
                <>
                  <div className="lg-fs-md">
                    Using <b>{logoFile.fileName}</b>
                    <span className="lg-text-muted"> · {Math.round(logoFile.byteSize / 1024)} KB · {logoFile.contentType}</span>
                  </div>
                  {/* Said because it rides on EVERY email. A 900 KB crest on
                      four thousand rates reminders is 3.6 GB of attachments,
                      and the council that notices is the one whose mail server
                      throttled them. */}
                  {logoFile.byteSize > 120 * 1024 && (
                    <div className="lg-fs-sm lg-mt-1 lg-email-letterhead__text-3">
                      That is on the large side for something attached to every email you send. A crest exported
                      at about 300 pixels wide is usually under 40 KB and looks identical at this size.
                    </div>
                  )}
                  <div className="lg-flex lg-gap-4 lg-items-center lg-mt-3">
                    <label className="lg-label lg-mb-0" htmlFor="lh-height">How tall, in pixels</label>
                    <input id="lh-height" type="range" min={16} max={160} step={2} value={f.logoHeight}
                           onChange={(e) => set('logoHeight', Number(e.target.value))} className="lg-flex-1" />
                    <span className="lg-tabular lg-fw-700 lg-email-letterhead__span-i3">{f.logoHeight}px</span>
                  </div>
                </>
              ) : (
                <div className="lg-fs-md lg-email-letterhead__text-4">
                  No logo has been uploaded for this council yet, so your emails will keep showing the coloured
                  band until one is. It is the same logo used on the sign-in page and on printed notices, so you
                  only ever upload it once.
                </div>
              )}
              <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/gif,image/webp" className="lg-email-letterhead__input-i4"
                     onChange={(e) => { const file = e.target.files?.[0]; if (file) uploadLogo(file); }} />
              <button className="lg-btn--sm lg-mt-3" onClick={() => fileRef.current?.click()}>
                {logoFile ? 'Replace the logo' : 'Upload a logo'}
              </button>
              <div className="lg-hint lg-mt-2" >
                PNG, JPEG, GIF or WebP, up to 1 MB. Not SVG: an SVG can contain a script and this image is shown
                on the sign-in page before anybody has signed in.
              </div>
            </div>
          )}

          {/* ---- the bottom ---- */}
          <div className="lg-fs-sm lg-fw-700 lg-text-ink lg-email-letterhead__block">THE BOTTOM OF THE EMAIL</div>
          <label className="lg-flex lg-gap-2 lg-items-center lg-fs-base lg-mb-2">
            <input type="checkbox" checked={!!f.footerEnabled} onChange={(e) => set('footerEnabled', e.target.checked)} />
            Put our contact details at the bottom of every email
          </label>
          <div className="lg-hint lg-mb-3 lg-email-letterhead__text-5">
            Worth doing. Several of these notices end with a sentence telling the resident not to reply, on an
            email they were sent <i>because</i> they contacted the council. Without this they are given nothing
            to use instead. Anything you leave empty is left out rather than printed as a blank line.
          </div>

          <div className={`${(f.footerEnabled) ? 'lg-email-letterhead__div-i5--v1a' : 'lg-email-letterhead__div-i5--v1b'}`}>
            <label className="lg-label">Name</label>
            <input className="lg-input lg-mb-0" value={f.footerName ?? ''} disabled={!f.footerEnabled}
                   onChange={(e) => set('footerName', e.target.value)}
                   placeholder={brand?.councilName || 'Your council'} />
            <div className="lg-hint">Leave empty to use your council's registered name.</div>

            <label className="lg-label lg-mt-3" >Address</label>
            <input className="lg-input lg-mb-0" value={f.footerAddress ?? ''} disabled={!f.footerEnabled}
                   onChange={(e) => set('footerAddress', e.target.value)}
                   placeholder="12 Civic Place, Elizabeth Hills NSW 2171" />

            <div className="lg-flex lg-gap-3 lg-mt-3">
              <div className="lg-flex-1">
                <label className="lg-label">Phone</label>
                <input className="lg-input lg-mb-0" value={f.footerPhone ?? ''} disabled={!f.footerEnabled}
                       onChange={(e) => set('footerPhone', e.target.value)} placeholder="02 9821 9222" />
              </div>
              <div className="lg-flex-1">
                <label className="lg-label">Email</label>
                <input className="lg-input lg-mb-0" value={f.footerEmail ?? ''} disabled={!f.footerEnabled}
                       onChange={(e) => set('footerEmail', e.target.value)} placeholder="council@council.nsw.gov.au" />
              </div>
            </div>
            <div className="lg-hint">Both become links a resident can tap on a phone.</div>

            <label className="lg-label lg-mt-3" >Website</label>
            <input className="lg-input lg-mb-0" value={f.footerWeb ?? ''} disabled={!f.footerEnabled}
                   onChange={(e) => set('footerWeb', e.target.value)} placeholder="council.nsw.gov.au" />

            <label className="lg-label lg-mt-3" >One more line of your own</label>
            <input className="lg-input lg-mb-0" value={f.footerExtra ?? ''} disabled={!f.footerEnabled}
                   onChange={(e) => set('footerExtra', e.target.value)}
                   placeholder="Customer service 8.30am to 4.30pm, Monday to Friday" />
            <div className="lg-hint">Office hours, an acknowledgement of country, an ABN — whatever sits at the bottom of your letterhead.</div>

            {/* ---- the links ----
                Label and address, not a row of named social fields, because the
                council that wants Bluesky and the council that wants "Report an
                outage" are both asking for the same thing. They are drawn as
                WORDS: an icon in an email is an image, and an image is either
                an attachment on every message this council sends or a fetch
                from somebody's server the moment a resident opens it, which is
                a read receipt nobody asked for. */}
            <label className="lg-label lg-mt-4" >Links</label>
            <div className="lg-hint lg-mb-2 lg-email-letterhead__text-5">
              Your Facebook page, a map of the customer service centre, your payments portal — whatever sits along
              the bottom of your website. They appear as words rather than logos, because a logo in an email is a
              picture fetched from a website, and that tells the website who opened your email and when.
            </div>
            {(f.footerLinks ?? []).map((l: any, i: number) => (
              <div key={i} className="lg-flex lg-gap-2 lg-mb-2 lg-items-center">
                <input className="lg-input lg-mb-0 lg-email-letterhead__input-i6" value={l.label ?? ''} disabled={!f.footerEnabled}
                       aria-label={`Name of link ${i + 1}`} placeholder="Facebook"
                       onChange={(e) => setLink(i, { ...l, label: e.target.value })} />
                <input className="lg-flex-1 lg-input lg-mb-0" value={l.url ?? ''} disabled={!f.footerEnabled}
                       aria-label={`Web address of link ${i + 1}`} placeholder="facebook.com/yourcouncil"
                       onChange={(e) => setLink(i, { ...l, url: e.target.value })} />
                {/* EVERY CONTROL IN THIS BLOCK, THIS BUTTON INCLUDED, IS DISABLED
                    BY THE SAME TICK BOX: "include a footer", switched off a little
                    way above. It is not a required field — there is no value to
                    supply — and editing a footer the council has switched off would
                    be editing something nobody will see. */}
                <button className="lg-btn--sm" title="Switch the footer on first." disabled={!f.footerEnabled}
                        aria-label={`Remove the link ${l.label || i + 1}`}
                        onClick={() => set('footerLinks', (f.footerLinks ?? []).filter((_: any, k: number) => k !== i))}>
                  Remove
                </button>
              </div>
            ))}
            {/* Same tick box as everything else in this block — see the note on
                the Remove button above. */}
            {(f.footerLinks ?? []).length < 8 && (
              <button className="lg-btn--ghost" title="Switch the footer on first." disabled={!f.footerEnabled}
                      onClick={() => set('footerLinks', [...(f.footerLinks ?? []), { label: '', url: '' }])}>
                Add a link
              </button>
            )}
            {(f.footerLinks ?? []).length >= 8 && (
              <div className="lg-hint">Eight is the most that fits at the bottom of an email read on a phone.</div>
            )}
          </div>

          <div className="lg-flex lg-gap-2 lg-mt-5">
            <button className="lg-btn" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save letterhead'}</button>
          </div>
        </div>

        {/* ---- what it looks like ---- */}
        <div className="lg-email-letterhead__div-i7">
          <div className="lg-fs-sm lg-fw-700 lg-text-ink lg-mb-2">WHAT YOUR RESIDENTS WILL SEE</div>
          <div className="lg-hint lg-mb-2" >
            A real notice, drawn by the same code that sends. Your crest travels inside each email rather than
            being fetched from a website, so it shows even for a resident with no internet at that moment, and
            opening the email tells nobody anything.
          </div>
          <div className="lg-email-letterhead__card-2">
            <iframe title="Letterhead preview" sandbox="" srcDoc={preview || ''}
                    className="lg-w-full lg-email-letterhead__frame" />
          </div>
          <div className="lg-hint lg-mt-2" >
            Colours come from <b className="lg-text-brand">Administration &rarr; Council Identity</b>, where your
            brand colour is set.
          </div>
        </div>
      </div>
    </div>
  );
}
