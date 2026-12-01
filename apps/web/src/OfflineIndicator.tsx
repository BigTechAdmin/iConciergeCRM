import { useEffect, useState } from 'react';
import { subscribeOffline, getOfflineStatus, listFailed, clearFailed, flush, type OfflineStatus, type OutboxItem } from './offline';
/* The only thing this widget takes from the kit, and the reason it takes it:
   the muted grey of the two sentences below is the one MUT in ui.ts, not a
   private copy of it. Nothing else here comes from the kit on purpose — the
   indicator draws its own furniture — but a colour is not furniture. */
import { alpha, cssVars, cssPx } from './ui';
import './styles/screens/batch2.css';

/** React hook exposing the live offline/sync status. */
export function useOfflineStatus(): OfflineStatus {
  const [s, setS] = useState<OfflineStatus>(getOfflineStatus());
  useEffect(() => subscribeOffline(setS), []);
  return s;
}

/**
 * A small, always-visible pill that tells the user their connection + sync state:
 *   - offline           → amber "Offline — changes will sync"
 *   - syncing / pending → "Syncing N…"
 *   - failed writes     → red, click to see what the server rejected
 *   - online & clear    → a quiet "Online" that fades into the background
 */
export function OfflineIndicator() {
  const s = useOfflineStatus();
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState<OutboxItem[]>([]);
  // The outbox lives in IndexedDB, which can refuse to open (private browsing,
  // a corrupt store, a quota refusal). Swallowing that left the panel saying
  // "Nothing outstanding." over a count that said otherwise, which is the worst
  // of both: the indicator insists something needs attention and the list that
  // is meant to say what says everything is fine.
  const [failedErr, setFailedErr] = useState<string | null>(null);

  useEffect(() => {
    if (!(open || s.failed > 0)) return;
    listFailed().then((rows) => { setFailed(rows); setFailedErr(null); })
      .catch((e) => { setFailed([]); setFailedErr(e?.message || 'Could not read the list of changes waiting to be re-entered.'); });
  }, [open, s.failed]);

  // `bd` is separate from `fg` because the border used to be written `${fg}22`.
  // That is an 8-digit hex and it needs a literal colour; the healthy state's
  // foreground is now a var() reference to the council's brand, and "var(…)22"
  // is not a colour — the border would silently disappear. Every other state is
  // a semantic hex and keeps its suffix.
  let bg = 'var(--lg-brand-chip)', fg = 'var(--lg-brand)', bd = 'var(--lg-brand-edge)', dot = 'var(--lg-teal-750)', label = 'Online';
  if (!s.online) { bg = 'var(--lg-warning-wash)'; fg = 'var(--lg-amber-750)'; bd = 'color-mix(in srgb, var(--lg-amber-750) 13%, transparent)'; dot = 'var(--lg-amber-550-2)'; label = 'Offline — changes will sync'; }
  if (s.online && (s.syncing || s.pending > 0)) { bg = 'var(--lg-info-wash)'; fg = 'var(--lg-blue-650-2)'; bd = 'color-mix(in srgb, var(--lg-blue-650-2) 13%, transparent)'; dot = 'var(--lg-blue-500-5)'; label = s.syncing ? `Syncing ${s.pending || ''}…`.trim() : `${s.pending} to sync`; }
  if (s.failed > 0) { bg = 'var(--lg-danger-wash)'; fg = 'var(--lg-red-650)'; bd = 'color-mix(in srgb, var(--lg-red-650) 13%, transparent)'; dot = 'var(--lg-danger)'; label = `${s.failed} need attention`; }

  const clickable = s.failed > 0;
  const interactive = clickable || s.pending > 0;

  return (
    <div className="lg-noprint lg-offline-indicator__layer">
      {open && s.failed > 0 && (
        <div className="lg-mb-3 lg-offline-indicator__card">
          <div className="lg-text-white lg-fw-700 lg-fs-md lg-flex lg-justify-between lg-offline-indicator__band">
            <span>Changes the server didn't accept</span>
            <button type="button" aria-label="Close the list of rejected changes" onClick={() => setOpen(false)}
              className="lg-text-white lg-pointer lg-p-0 lg-offline-indicator__btn">×</button>
          </div>
          <div className="lg-p-3 lg-offline-indicator__box">
            <div className="lg-fs-sm lg-text-muted lg-mb-3">
              These were made offline but the server rejected them when reconnecting (usually a validation or a change someone else made first). Re-enter them, then dismiss.
            </div>
            {failedErr && (
              <div role="alert" className="lg-text-danger lg-fs-md lg-mb-3 lg-offline-indicator__band-2">
                {failedErr}
              </div>
            )}
            {failed.map((f, i) => (
              <div key={i} className={`lg-fs-md lg-offline-indicator__padding-sp-2-0 ${(i) ? 'lg-offline-indicator__div-i1--v1a' : 'lg-offline-indicator__div-i1--v1b'}`}>
                <div className="lg-fw-700">{f.method} {f.path.replace('/api/', '')}</div>
                <div className="lg-offline-indicator__color-red-650">{f.error || 'Rejected'}</div>
              </div>
            ))}
            {failed.length === 0 && !failedErr && <div className="lg-fs-md lg-text-muted">Nothing outstanding.</div>}
          </div>
          <div className="lg-flex lg-justify-end lg-gap-2 lg-offline-indicator__box-2">
            <button className="lg-offline-indicator__btn-ghost" onClick={() => { clearFailed(); setOpen(false); }}>Dismiss all</button>
          </div>
        </div>
      )}
      {/* The pill is the ONLY way to open the rejected-changes list and the only
          way to force a sync, so when either of those is available it has to be
          a real button: on a <div onClick> a keyboard user could neither reach
          it nor operate it (WCAG 2.1.1). With nothing to do it stays a plain
          element so it does not sit in the tab order saying nothing. */}
      {interactive ? (
        <button type="button"
          onClick={() => { if (clickable) setOpen((o) => !o); else if (s.pending > 0) flush(); }}
          aria-expanded={clickable ? open : undefined}
          /* The name keeps the visible label first, then says what the button
             does, so it satisfies Label in Name and still tells a screen-reader
             user what pressing it will produce. */
          aria-label={clickable ? `${label}. Show what the server rejected.` : `${label}. Sync now.`}
          title={s.online ? (s.pending ? 'Waiting to sync, click to sync now' : 'Connected') : 'Working offline, your changes are saved and will sync automatically'}
          className="lg-pointer lg-inline-flex lg-offline-indicator__pill lg-offline-indicator__button-i2" style={cssVars({ '--lg-offline-indicator-i2-background': cssPx(bg), '--lg-offline-indicator-i2-color': cssPx(fg), '--lg-offline-indicator-i2-border': cssPx(`1px solid ${bd}`) })}>
          <span className="lg-offline-indicator__dot lg-offline-indicator__span-i3" style={cssVars({ '--lg-offline-indicator-i3-background': cssPx(dot), '--lg-offline-indicator-i3-box-shadow': cssPx(s.syncing ? `0 0 0 3px ${alpha(dot, 0x33 / 255)}` : 'none') })} />
          {label}
        </button>
      ) : (
        <div
          title={s.online ? 'Connected' : 'Working offline, your changes are saved and will sync automatically'}
          className="lg-inline-flex lg-offline-indicator__pill-2 lg-offline-indicator__div-i4" style={cssVars({ '--lg-offline-indicator-i4-background': cssPx(bg), '--lg-offline-indicator-i4-color': cssPx(fg), '--lg-offline-indicator-i4-border': cssPx(`1px solid ${bd}`) })}>
          <span className="lg-offline-indicator__dot lg-offline-indicator__span-i5" style={cssVars({ '--lg-offline-indicator-i5-background': cssPx(dot), '--lg-offline-indicator-i5-box-shadow': cssPx(s.syncing ? `0 0 0 3px ${alpha(dot, 0x33 / 255)}` : 'none') })} />
          {label}
        </div>
      )}
    </div>
  );
}

/* NOT A CHIP, and deliberately outside StatusChip: this is the FLOATING TOAST
   the offline indicator draws over the page — it has a drop shadow, it holds
   buttons, and it is furniture rather than a status on a row. See the note above
   CHIP_BUDGET in db/staffnavtest.js. */

